import { compareAssessments } from '../domain/assessment-comparison';
import { createCorrectionSchema, interpretCorrection } from '../domain/plan-correction';
import type { PlanValidationContext } from '../domain/plan-validation';
import { createAiPlanSchema, validateAiPlan, type PlanValidationIssue } from '../domain/ai-plan-schema';
export { createAiPlanSchema, validateAiPlan, type PlanValidationIssue } from '../domain/ai-plan-schema';
import type { PlanAssessment } from '../domain/plan-validation';
import { randomUUID } from 'node:crypto';
import { plannerTraceEnabled, tracePlanner, withPlannerTrace } from '../debug/planner-trace';
import { comparePlans, debugPlan } from '../debug/planner-comparison';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import OpenAI from 'openai';
import { zodTextFormat } from 'openai/helpers/zod';

import { writeStructuredLog } from '../../../common/http/json-logger';
import {
  AiPlannerError,
  AiPlannerInput,
  AiPlannerOutput,
  AiPlannerPort,
  AiPlannerContext,
} from '../domain/ai-planner.port';

import {
  AI_PLANNER_PROMPT_VERSION,
  AI_PLANNER_REVIEW_SYSTEM_PROMPT,
  buildPlannerSystemPrompt,
  buildPlannerUserInput,
} from './ai-planner-prompts';
export { AI_PLANNER_SYSTEM_PROMPT } from './ai-planner-prompts';

@Injectable()
export class OpenAiPlannerAdapter implements AiPlannerPort {
  private readonly client: OpenAI;
  private readonly model: string;
  private readonly maxOutputTokens: number;
  private readonly timeoutMs: number;

  constructor(private readonly config: ConfigService) {
    this.timeoutMs = config.getOrThrow<number>('OPENAI_TIMEOUT_MS');
    this.client = new OpenAI({
      apiKey: config.getOrThrow<string>('OPENAI_API_KEY'),
      timeout: config.getOrThrow<number>('OPENAI_TIMEOUT_MS'),
      maxRetries: config.getOrThrow<number>('OPENAI_MAX_RETRIES'),
    });
    this.model = config.getOrThrow<string>('OPENAI_MODEL');
    this.maxOutputTokens = config.getOrThrow<number>('OPENAI_MAX_OUTPUT_TOKENS');
    writeStructuredLog('info', 'ai.planner.config', { model: this.model, timeoutMs: this.timeoutMs, maxOutputTokens: this.maxOutputTokens, maxRetries: this.client.maxRetries, streaming: true });
  }

  async generate(input: AiPlannerInput, context?: AiPlannerContext): Promise<AiPlannerOutput> {
    return withPlannerTrace(this.config, context ?? { generationId: randomUUID(), tripId: 'standalone' }, () => this.executeGenerate(input, context));
  }

  private async executeGenerate(input: AiPlannerInput, context?: AiPlannerContext): Promise<AiPlannerOutput> {
    const startedAt = Date.now();
    const controller = new AbortController();
    const deadlineMs = Math.min(startedAt + this.timeoutMs, context?.deadlineMs ?? Infinity);
    const deadline = setTimeout(() => controller.abort(), Math.max(0, deadlineMs - startedAt));
    let responseId: string | undefined;
    let phase = 'connecting';
    let lastEventAt = startedAt;
    let lastProgressLogAt = 0;
    let completedSearches = 0;
    const calls: Array<{ pass: string; responseId?: string; status: string; usage: unknown; model: string; webSearchCalls: number; elapsedMs: number }> = [];
    const usage = { inputTokens: 0, outputTokens: 0 };
    const searchContext: unknown[] = [];
    try {
      const schema = createAiPlanSchema(
        input.places.map((place) => place.id),
        input.days.map((day) => day.date),
      );
      const request = buildPlannerUserInput(input);
      let correctionIds: string[] = [];
      const runPass = async (
        pass: 'generate' | 'review' | 'repair',
        messages: Array<{ role: 'system' | 'user'; content: string }>,
      ): Promise<AiPlannerOutput> => {
        writeStructuredLog('info', 'ai.planner.prompt', {
          generationId: context?.generationId, tripId: context?.tripId, version: AI_PLANNER_PROMPT_VERSION, model: this.model,
          timeoutMs: this.timeoutMs, maxOutputTokens: this.maxOutputTokens, phase: pass,
        });
        const callStartedAt = Date.now();
        let rawOutputText = '';
        let rawTextTruncated = false;
        tracePlanner(`${pass}.request`, { messages, promptVersion: AI_PLANNER_PROMPT_VERSION, model: this.model, reasoning: 'not_explicitly_set', maxOutputTokens: this.maxOutputTokens, toolChoice: pass === 'generate' ? 'required' : 'auto' });
        let callModel = this.model;
        let webSearchCalls = 0;
        let callUsage: OpenAI.Responses.ResponseUsage | undefined;
        let callResponseId: string | undefined;
        let callStatus = 'transport_failure';
        try {
          const stream = this.client.responses.stream({
            model: this.model,
            max_output_tokens: this.maxOutputTokens,
            tools: [{ type: 'web_search', external_web_access: true, user_location: { type: 'approximate' } }],
            tool_choice: pass === 'generate' ? 'required' : 'auto',
            include: ['web_search_call.action.sources'],
            input: messages,
            text: { format: zodTextFormat(pass !== 'generate' && correctionIds.length ? createCorrectionSchema(input, correctionIds) : schema, 'trip_itinerary') },
          }, { signal: controller.signal });
          stream.on('event', (event) => {
            lastEventAt = Date.now();
            const previousPhase = phase;
            const passPhase = (value: string) => pass === 'generate' ? value : `review_${value}`;
            if ('response' in event && event.response && typeof event.response === 'object') {
              const snapshot = event.response;
              callResponseId = snapshot.id;
              if (snapshot.usage) callUsage = snapshot.usage;
              if (snapshot.model) callModel = snapshot.model;
              if (snapshot.status) callStatus = snapshot.status;
            }
            if (event.type === 'response.created') responseId = event.response.id;
            if (event.type === 'response.in_progress') phase = passPhase('planning');
            if (event.type.startsWith('response.web_search_call.')) phase = passPhase('web_search');
            if (event.type === 'response.web_search_call.completed') { completedSearches += 1; webSearchCalls += 1; }
            if (event.type === 'response.output_text.delta') {
              phase = passPhase('writing');
              if (plannerTraceEnabled()) {
                if (rawOutputText.length + event.delta.length <= 256 * 1024) rawOutputText += event.delta;
                else rawTextTruncated = true;
              }
            }
            if (event.type === 'response.completed') phase = passPhase('completed');
            if (phase !== previousPhase || event.type === 'response.web_search_call.completed' || lastEventAt - lastProgressLogAt >= 15_000) {
              lastProgressLogAt = lastEventAt;
              writeStructuredLog('info', 'ai.planner.progress', {
                generationId: context?.generationId, tripId: context?.tripId, responseId, model: this.model, phase, pass, streamEvent: event.type,
                elapsedMs: lastEventAt - startedAt, completedSearches,
              });
            }
          });
          const response = await stream.finalResponse();
          callResponseId = response.id ?? callResponseId;
          callModel = response.model ?? callModel;
          webSearchCalls = Math.max(webSearchCalls, response.output.filter((item) => item.type === 'web_search_call').length);
          callStatus = response.status ?? 'unknown';
          callUsage = response.usage ?? callUsage;
          tracePlanner(`${pass}.response`, () => ({
            rawOutputText: response.output.flatMap((item) => item.type === 'message' ? item.content.flatMap((part) => part.type === 'output_text' ? [part.text] : []) : []).join(''),
            parsed: response.output_parsed ?? null, responseId: callResponseId, status: callStatus, model: callModel,
            reasoning: response.reasoning ? { effort: response.reasoning.effort } : null,
            elapsedMs: Date.now() - callStartedAt,
            webSearchCalls, searches: response.output.filter((item) => item.type === 'web_search_call'),
            usageRef: { event: 'ai.planner.call_usage', generationId: context?.generationId ?? null, pass, responseId: callResponseId },
          }));
          if (pass === 'generate') {
            // Compact discovery metadata, not evidence of opening hours or reservation availability.
            for (const item of response.output) {
              if (item.type === 'web_search_call' && 'action' in item && searchContext.length < 6) {
                searchContext.push(JSON.stringify(item.action).slice(0, 1000));
              }
            }
          }
          writeStructuredLog('info', 'ai.planner.web_search', {
            generationId: context?.generationId, tripId: context?.tripId, responseId, pass,
            calls: response.output.filter((item) => item.type === 'web_search_call').length,
          });
          writeStructuredLog('info', 'ai.planner.response', {
            generationId: context?.generationId, tripId: context?.tripId, responseId, pass, status: response.status, maxOutputTokens: this.maxOutputTokens,
            usage: response.usage, incompleteDetails: response.incomplete_details,
          });
          if (response.status === 'incomplete') throw new AiPlannerError(
            response.incomplete_details?.reason === 'max_output_tokens' ? 'output_limit' : 'incomplete',
            { responseId, pass, maxOutputTokens: this.maxOutputTokens, usage: response.usage, incompleteDetails: response.incomplete_details },
          );
          if (response.status !== 'completed' && response.status !== 'failed') throw new AiPlannerError('incomplete', { responseId, pass, status: response.status });
          if (response.status === 'failed') throw new AiPlannerError('provider_failure', { responseId, pass, providerError: response.error });
          if (response.output.some((item) => item.type === 'message' && item.content.some((content) => content.type === 'refusal'))) {
            throw new AiPlannerError('refused', { responseId, pass });
          }
          if (!response.output_parsed) throw new AiPlannerError('invalid_output', { responseId, pass });
          if (pass !== 'generate' && correctionIds.length && !createCorrectionSchema(input, correctionIds).safeParse(response.output_parsed).success) throw new AiPlannerError('invalid_output', { issue: 'correction_schema' });
          return { days: response.output_parsed.days };
        } catch (error) {
          tracePlanner(`${pass}.failure`, { rawOutputText, rawTextTruncated, responseId: callResponseId, status: callStatus,
            errorName: error instanceof Error ? error.name : 'UnknownError', reason: error instanceof AiPlannerError ? error.reason : 'provider_or_parse_failure',
            usageRef: { event: 'ai.planner.call_usage', generationId: context?.generationId ?? null, pass, responseId: callResponseId },
          });
          throw error;
        } finally {
          usage.inputTokens += callUsage?.input_tokens ?? 0;
          usage.outputTokens += callUsage?.output_tokens ?? 0;
          const call = { pass, responseId: callResponseId, status: callStatus, usage: callUsage ?? null, model: callModel, webSearchCalls, elapsedMs: Date.now() - callStartedAt };
          calls.push(call);
          writeStructuredLog('info', 'ai.planner.call_usage', {
            generationId: context?.generationId, tripId: context?.tripId, ...call, usageKnown: Boolean(callUsage),
            // Pricing depends on model, cached tokens, reasoning tokens and search usage; never invent a charge.
            cost: null,
          });
        }
      };

      let draft = await runPass('generate', [
        { role: 'system', content: buildPlannerSystemPrompt() },
        { role: 'user', content: JSON.stringify(request) },
      ]);
      const assess = async (plan: AiPlannerOutput, identities?: PlanValidationContext['identities'], pass = 'generate'): Promise<PlanAssessment> => {
        try {
          controller.signal.throwIfAborted();
          const result: PlanAssessment = context?.assess ? await context.assess(plan, { signal: controller.signal, deadlineMs, identities }) : { issues: [], resolvedVisits: [], execution: { status: 'not_executed', reason: 'no_assessor' } };
          result.execution ??= { status: 'completed' };
          tracePlanner(`${pass}.assessment_status`, result.execution); return result;
        } catch (error) {
          tracePlanner(`${pass}.assessment_status`, { status: controller.signal.aborted ? 'interrupted' : 'failed', reason: error instanceof Error ? error.name : 'UnknownError' }); throw error;
        }
      };
      let structuralIssues = validateAiPlan(draft, input);
      let draftAssessment: PlanAssessment = structuralIssues.some((i) => i.issue !== 'overlap') ? { issues: [], resolvedVisits: [], execution: { status: 'not_executed', reason: 'generate_structure_failed' } } : await assess(draft);
      if (context?.correctTimes) {
        const corrected = await context.correctTimes(draft, draftAssessment, { signal: controller.signal, deadlineMs });
        draft = corrected.plan; draftAssessment = corrected.assessment; structuralIssues = validateAiPlan(draft, input);
      }
      const draftIssues = [...structuralIssues, ...draftAssessment.issues.filter((issue) => issue.severity === 'error')];
      writeStructuredLog('info', 'ai.planner.validation', { generationId: context?.generationId, tripId: context?.tripId, pass: 'generate', issues: draftIssues.map(publicIssue) });
      tracePlanner('generate.validation', { issues: draftIssues, physicalAssessment: draftAssessment.execution });
      const remainingMs = deadlineMs - Date.now();
      const reviewBudgetMs = Math.min(30_000, Math.ceil(this.timeoutMs * 0.2));
      if (draftIssues.length === 0 && remainingMs < reviewBudgetMs) {
        tracePlanner('review.selection', { selected: 'generate', reason: 'insufficient_remaining_time', remainingMs, reviewBudgetMs });
        writeStructuredLog('info', 'ai.planner.review_skipped', { generationId: context?.generationId, tripId: context?.tripId, remainingMs, reviewBudgetMs });
        return { ...draft, usage };
      }
      const semanticReview = Boolean(input.additionalRequests?.trim());
      const needsRepair = draftIssues.length > 0 || draftAssessment.issues.some((issue) => issue.severity === 'review');
      if (context?.assess && !needsRepair && !semanticReview) {
        tracePlanner('review.selection', { selected: 'generate', reason: 'no_issues_or_semantic_request', fallback: false });
        return { ...draft, usage };
      }
      if (context?.assess && remainingMs <= 1_000) throw new AiPlannerError('timeout', { issue: 'insufficient_repair_budget', draftIssues });
      const correctionPass = context?.assess && needsRepair ? 'repair' : 'review';
      correctionIds = draftAssessment.resolvedVisits.flatMap((r) => r.visitId ? [r.visitId] : []);
      try {
        const rawReviewed = await runPass(correctionPass, [
          { role: 'system', content: `${buildPlannerSystemPrompt()}\n\n${AI_PLANNER_REVIEW_SYSTEM_PROMPT}` },
          { role: 'user', content: JSON.stringify({ request, draft: { days: draft.days }, ...(correctionIds.length ? { visitIdentities: draftAssessment.resolvedVisits.map(({ date, visitIndex, visitId, place }) => ({ date, visitIndex, visitId, googlePlaceId: place?.googlePlaceId ?? null })) } : {}), ...compactValidationContext([...structuralIssues, ...draftAssessment.issues], draftAssessment.resolvedVisits), semanticReview: input.additionalRequests, searchContext }) },
        ]);
        const correction = correctionIds.length ? interpretCorrection(rawReviewed, draft, draftAssessment, input) : null;
        let reviewed = correction?.plan ?? rawReviewed;
        let reviewStructuralIssues = [...validateAiPlan(reviewed, input), ...(correction?.issues ?? [])];
        tracePlanner('correction.gate', { status: 'completed', passed: reviewStructuralIssues.length === 0, issues: reviewStructuralIssues });
        let reviewAssessment: PlanAssessment = reviewStructuralIssues.length ? { issues: [], resolvedVisits: [], execution: { status: 'not_executed', reason: 'correction_gate_failed' } } : await assess(reviewed, correction?.identities, correctionPass);
        if (reviewStructuralIssues.length) tracePlanner(`${correctionPass}.assessment_status`, reviewAssessment.execution);
        if (!reviewStructuralIssues.length && reviewAssessment.execution?.status === 'completed' && context?.correctTimes) {
          tracePlanner('server.time_correction_phase', { pass: correctionPass });
          const corrected = await context.correctTimes(reviewed, reviewAssessment, { signal: controller.signal, deadlineMs });
          reviewed = corrected.plan;
          reviewAssessment = corrected.assessment;
          reviewStructuralIssues = validateAiPlan(reviewed, input);
        }
        tracePlanner('correction.identities', { identities: correction?.identities ?? [], issues: correction?.issues ?? [] });
        tracePlanner('correction.assessment_comparison', compareAssessments(draftAssessment, reviewAssessment));
        const reviewIssues: PlanValidationIssue[] = [...reviewStructuralIssues, ...reviewAssessment.issues.filter((issue) => issue.severity === 'error')];
        // A localized repair must not silently rewrite unrelated dates. Free-form requests may span dates.
        if (context?.assess && !semanticReview) {
          const affected = new Set([...draftIssues, ...draftAssessment.issues.filter((issue) => issue.severity === 'review')].map((issue) => issue.date));
          for (const day of draft.days) if (!affected.has(day.date) && JSON.stringify(day) !== JSON.stringify(reviewed.days.find((d) => d.date === day.date))) {
            reviewIssues.push({ issue: 'UNRELATED_DAY_CHANGED', date: day.date });
          }
        }
        if (correctionPass === 'repair') tracePlanner('repair.validation', { issues: reviewIssues, assessment: reviewAssessment });
        tracePlanner('review.validation', { issues: reviewIssues, draftIssues, assessment: reviewAssessment });
        tracePlanner('compare.generate_review', () => comparePlans(debugPlan(draft), debugPlan(reviewed), input.days.map((day) => day.date)));
        writeStructuredLog('info', 'ai.planner.validation', { generationId: context?.generationId, tripId: context?.tripId, draftIssues: draftIssues.map(publicIssue), reviewIssues: reviewIssues.map(publicIssue) });
        if (reviewIssues.length > 0) throw new AiPlannerError('invalid_output', { pass: correctionPass, issues: reviewIssues });
        writeStructuredLog('info', 'ai.planner.review_accepted', {
          generationId: context?.generationId, tripId: context?.tripId, repairedDraft: draftIssues.length > 0,
          changedDayCount: reviewed.days.filter((day) => JSON.stringify(day) !== JSON.stringify(draft.days.find((candidate) => candidate.date === day.date))).length,
        });
        tracePlanner('review.selection', { selected: correctionPass, fallback: false });
        return { ...reviewed, usage };
      } catch (reviewError) {
        tracePlanner('review.selection', { selected: draftIssues.length === 0 ? 'generate' : null, fallback: draftIssues.length === 0, reason: reviewError instanceof AiPlannerError ? reviewError.reason : 'provider_failure', draftIssues });
        writeStructuredLog('warn', 'ai.planner.review_fallback', {
          generationId: context?.generationId, tripId: context?.tripId, draftValid: draftIssues.length === 0,
          reason: reviewError instanceof AiPlannerError ? reviewError.reason : 'provider_failure',
          errorName: reviewError instanceof Error ? reviewError.name : typeof reviewError,
        });
        if (draftIssues.length > 0) throw new AiPlannerError('invalid_output', {
          issue: 'no_valid_plan', draftIssues, calls,
          reviewFailure: reviewError instanceof AiPlannerError ? reviewError.details : providerErrorDetails(reviewError),
        });
        return { ...draft, usage };
      }
    } catch (error) {
      if (error instanceof AiPlannerError) {
        Object.assign(error.details, { calls });
        throw error;
      }
      const timedOut = controller.signal.aborted || error instanceof OpenAI.APIConnectionTimeoutError;
      const details = {
        generationId: context?.generationId, tripId: context?.tripId, ...providerErrorDetails(error), responseId, model: this.model, phase,
        timeoutMs: this.timeoutMs, elapsedMs: Date.now() - startedAt,
        lastEventAgoMs: Date.now() - lastEventAt, completedSearches, calls,
      };
      writeStructuredLog('error', 'ai.planner.provider_failure', details);
      throw new AiPlannerError(timedOut ? 'timeout' : 'provider_failure', details);
    } finally {
      clearTimeout(deadline);
    }
  }

}

function providerErrorDetails(error: unknown): Record<string, unknown> {
  if (!error || typeof error !== 'object') return { errorType: typeof error };
  const candidate = error as Record<string, unknown>;
  return {
    errorName: typeof candidate.name === 'string' ? candidate.name : error.constructor?.name,
    errorMessage: typeof candidate.message === 'string' ? candidate.message.slice(0, 500) : undefined,
    statusCode: typeof candidate.status === 'number' ? candidate.status : undefined,
    errorCode: typeof candidate.code === 'string' ? candidate.code : undefined,
    errorType: typeof candidate.type === 'string' ? candidate.type : undefined,
    providerRequestId: typeof candidate.request_id === 'string'
      ? candidate.request_id
      : typeof candidate.requestId === 'string' ? candidate.requestId : undefined,
  };
}

function publicIssue(issue: PlanValidationIssue) { return { issue: issue.issue, date: issue.date, visitIndex: issue.visitIndex }; }

/** Remove repeated provider presentation data; keep IDs, periods and actual route evidence. */
function compactValidationContext(issues: PlanValidationIssue[], resolvedVisits: PlanAssessment['resolvedVisits']) {
  const compact = (value: unknown, issueEvidence: boolean): unknown => {
    if (Array.isArray(value)) return value.map((item: unknown) => compact(item, issueEvidence));
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).filter(([key]) => !['weekdayDescriptions', 'openNow', 'nextOpenTime'].includes(key)
      && !(issueEvidence && ['regularOpeningHours', 'address', 'latitude', 'longitude'].includes(key)))
      .map(([key, item]) => [key, compact(item, issueEvidence)]));
  };
  return { validationIssues: compact(issues, true), resolvedVisits: compact(resolvedVisits, false) };
}
