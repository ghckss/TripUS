import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import OpenAI from 'openai';
import { zodTextFormat } from 'openai/helpers/zod';
import { z } from 'zod';

import { isGenericActivityName } from '../domain/ai-planner-place';
import { writeStructuredLog } from '../../../common/http/json-logger';
import {
  AiPlannerError,
  AiPlannerInput,
  AiPlannerOutput,
  AiPlannerPort,
} from '../domain/ai-planner.port';

import {
  AI_PLANNER_PROMPT_VERSION,
  AI_PLANNER_REVIEW_SYSTEM_PROMPT,
  buildPlannerSystemPrompt,
  buildPlannerUserInput,
  requestedDailyTimeWindow,
} from './ai-planner-prompts';
export { AI_PLANNER_SYSTEM_PROMPT } from './ai-planner-prompts';

const timeMinutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));

export type PlanValidationIssue = { issue: string; date?: string; visitIndex?: number };

/** Structural validation belongs to the schema; cross-visit and request constraints belong here. */
export function validateAiPlan(output: AiPlannerOutput, input: AiPlannerInput): PlanValidationIssue[] {
  const parsed = createAiPlanSchema(input.places.map((place) => place.id), input.days.map((day) => day.date)).safeParse(output);
  if (!parsed.success) return [{ issue: 'schema' }];
  const issues: PlanValidationIssue[] = [];
  const expected = new Set(input.days.map((day) => day.date));
  const seen = new Set<string>();
  const window = requestedDailyTimeWindow(input.additionalRequests);
  if (output.days.length === 0) issues.push({ issue: 'empty_days' });
  for (const day of output.days) {
    if (!expected.has(day.date) || seen.has(day.date)) issues.push({ issue: 'invalid_day_reference', date: day.date });
    seen.add(day.date);
    // 09:00–21:00 is planning guidance, not a hard boundary. Only explicit limits can make a day unavailable.
    const lower = Math.max(window ? timeMinutes(window.startTime) : 0,
      day.date === input.trip.startDate && input.trip.startPoint?.time ? timeMinutes(input.trip.startPoint.time) : 0);
    const upper = Math.min(window ? timeMinutes(window.endTime) : 1440,
      day.date === input.trip.endDate && input.trip.endPoint?.time ? timeMinutes(input.trip.endPoint.time) : 1440);
    if (day.visits.length === 0 && upper > lower) issues.push({ issue: 'empty_visits', date: day.date });
    if (day.visits.length > 0 && day.visits.every((visit) => visit.savedPlaceId === null && isGenericActivityName(visit.placeName))) {
      issues.push({ issue: 'no_place_visits', date: day.date });
    }
    let previousEnd = -1;
    for (const { visit, index } of day.visits.map((visit, index) => ({ visit, index })).sort((a, b) => timeMinutes(a.visit.startTime) - timeMinutes(b.visit.startTime))) {
      const start = timeMinutes(visit.startTime);
      const end = start + visit.durationMinutes;
      if (start < lower || end > upper) issues.push({ issue: 'time_boundary', date: day.date, visitIndex: index });
      if (start < previousEnd) issues.push({ issue: 'overlap', date: day.date, visitIndex: index });
      previousEnd = Math.max(previousEnd, end);
      // App-managed boundary connections are not real tourism or meal visits.
      if (input.trip.lodgings.some((lodging) => lodging.savedPlaceId === visit.savedPlaceId || lodging.name === visit.placeName)
        || [input.trip.startPoint, input.trip.endPoint].some((point) => point?.name === visit.placeName)) {
        issues.push({ issue: 'boundary_visit', date: day.date, visitIndex: index });
      }
    }
  }
  for (const date of expected) if (!seen.has(date)) issues.push({ issue: 'missing_date', date });
  return issues;
}

export function createAiPlanSchema(allowedPlaceIds: string[], itineraryDates: string[]) {
  const savedPlaceId = allowedPlaceIds.length > 0
    ? z.enum(allowedPlaceIds as [string, ...string[]]).nullable()
    : z.null();
  const date = itineraryDates.length > 0
    ? z.enum(itineraryDates as [string, ...string[]])
    : z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
  const visit = z.strictObject({
    savedPlaceId,
    placeName: z.string().min(1),
    regionName: z.string().min(1),
    startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    durationMinutes: z.number().int().min(1),
    description: z.string().min(1).max(500),
    mealType: z.enum(['breakfast', 'lunch', 'dinner']).nullable(),
  });
  return z.strictObject({
    days: z.array(z.strictObject({ date, visits: z.array(visit) })),
  });
}

@Injectable()
export class OpenAiPlannerAdapter implements AiPlannerPort {
  private readonly client: OpenAI;
  private readonly model: string;
  private readonly maxOutputTokens: number;
  private readonly timeoutMs: number;

  constructor(config: ConfigService) {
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

  async generate(input: AiPlannerInput, context?: { generationId: string; tripId: string }): Promise<AiPlannerOutput> {
    const startedAt = Date.now();
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), this.timeoutMs);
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
      const runPass = async (
        pass: 'generate' | 'review',
        messages: Array<{ role: 'system' | 'user'; content: string }>,
      ): Promise<AiPlannerOutput> => {
        writeStructuredLog('info', 'ai.planner.prompt', {
          ...context, version: AI_PLANNER_PROMPT_VERSION, model: this.model,
          timeoutMs: this.timeoutMs, maxOutputTokens: this.maxOutputTokens, phase: pass,
        });
        const callStartedAt = Date.now();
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
            text: { format: zodTextFormat(schema, 'trip_itinerary') },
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
            if (event.type === 'response.output_text.delta') phase = passPhase('writing');
            if (event.type === 'response.completed') phase = passPhase('completed');
            if (phase !== previousPhase || event.type === 'response.web_search_call.completed' || lastEventAt - lastProgressLogAt >= 15_000) {
              lastProgressLogAt = lastEventAt;
              writeStructuredLog('info', 'ai.planner.progress', {
                ...context, responseId, model: this.model, phase, pass, streamEvent: event.type,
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
          if (pass === 'generate') {
            // Compact discovery metadata, not evidence of opening hours or reservation availability.
            for (const item of response.output) {
              if (item.type === 'web_search_call' && 'action' in item && searchContext.length < 6) {
                searchContext.push(JSON.stringify(item.action).slice(0, 1000));
              }
            }
          }
          writeStructuredLog('info', 'ai.planner.web_search', {
            ...context, responseId, pass,
            calls: response.output.filter((item) => item.type === 'web_search_call').length,
          });
          writeStructuredLog('info', 'ai.planner.response', {
            ...context, responseId, pass, status: response.status, maxOutputTokens: this.maxOutputTokens,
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
          return { days: response.output_parsed.days };
        } finally {
          usage.inputTokens += callUsage?.input_tokens ?? 0;
          usage.outputTokens += callUsage?.output_tokens ?? 0;
          const call = { pass, responseId: callResponseId, status: callStatus, usage: callUsage ?? null, model: callModel, webSearchCalls, elapsedMs: Date.now() - callStartedAt };
          calls.push(call);
          writeStructuredLog('info', 'ai.planner.call_usage', {
            ...context, ...call, usageKnown: Boolean(callUsage),
            // Pricing depends on model, cached tokens, reasoning tokens and search usage; never invent a charge.
            cost: null,
          });
        }
      };

      const draft = await runPass('generate', [
        { role: 'system', content: buildPlannerSystemPrompt() },
        { role: 'user', content: JSON.stringify(request) },
      ]);
      const draftIssues = validateAiPlan(draft, input);
      writeStructuredLog('info', 'ai.planner.validation', { ...context, pass: 'generate', issues: draftIssues });
      const remainingMs = this.timeoutMs - (Date.now() - startedAt);
      const reviewBudgetMs = Math.min(30_000, Math.ceil(this.timeoutMs * 0.2));
      if (draftIssues.length === 0 && remainingMs < reviewBudgetMs) {
        writeStructuredLog('info', 'ai.planner.review_skipped', { ...context, remainingMs, reviewBudgetMs });
        return { ...draft, usage };
      }
      try {
        const reviewed = await runPass('review', [
          { role: 'system', content: `${buildPlannerSystemPrompt()}\n\n${AI_PLANNER_REVIEW_SYSTEM_PROMPT}` },
          { role: 'user', content: JSON.stringify({ request, draft: { days: draft.days }, validationIssues: draftIssues, searchContext }) },
        ]);
        const reviewIssues = validateAiPlan(reviewed, input);
        writeStructuredLog('info', 'ai.planner.validation', { ...context, draftIssues, reviewIssues });
        if (reviewIssues.length > 0) throw new AiPlannerError('invalid_output', { pass: 'review', issues: reviewIssues });
        writeStructuredLog('info', 'ai.planner.review_accepted', {
          ...context, repairedDraft: draftIssues.length > 0,
          changedDayCount: reviewed.days.filter((day) => JSON.stringify(day) !== JSON.stringify(draft.days.find((candidate) => candidate.date === day.date))).length,
        });
        return { ...reviewed, usage };
      } catch (reviewError) {
        writeStructuredLog('warn', 'ai.planner.review_fallback', {
          ...context, draftValid: draftIssues.length === 0,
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
        ...context, ...providerErrorDetails(error), responseId, model: this.model, phase,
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
