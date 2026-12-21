import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

import * as logs from '../../../common/http/json-logger';
import type { AiPlannerContext, AiPlannerInput } from '../domain/ai-planner.port';
import { ConfigService } from '@nestjs/config';
import { createAiPlanSchema, validateAiPlan, OpenAiPlannerAdapter } from './openai-ai-planner.adapter';

const date = '2026-12-03';
const savedPlaceId = '30000000-0000-4000-8000-000000000001';
const visit = {
  savedPlaceId: null, placeName: '서울숲', regionName: '서울특별시',
  startTime: '09:00', durationMinutes: 120, description: '계절별 숲과 정원', mealType: null,
};

describe('day visit response schema', () => {
  it('supports mixed registered and new places in a single ordered day', () => {
    const output = { days: [{ date, visits: [{ ...visit, savedPlaceId }, visit] }] };
    expect(createAiPlanSchema([savedPlaceId], [date]).parse(output)).toEqual(output);
  });
  it('supports new visits without registered places or arrays forced empty', () => {
    const schema = createAiPlanSchema([], [date]);
    expect(schema.safeParse({ days: [{ date, visits: [visit] }] }).success).toBe(true);
    expect(schema.safeParse({ days: [{ date, visits: [{ ...visit, savedPlaceId }] }] }).success).toBe(false);
  });
  it('restricts saved place IDs and dates to supplied references', () => {
    const schema = createAiPlanSchema(['30000000-0000-4000-8000-000000000002'], [date]);
    expect(schema.safeParse({ days: [{ date, visits: [{ ...visit, savedPlaceId }] }] }).success).toBe(false);
    expect(schema.safeParse({ days: [{ date: '2026-11-09', visits: [visit] }] }).success).toBe(false);
  });
  it('does not judge visit counts, sparse output or long dwell times', () => {
    const schema = createAiPlanSchema([], [date]);
    expect(schema.safeParse({ days: [] }).success).toBe(true);
    expect(schema.safeParse({ days: [{ date, visits: [] }] }).success).toBe(true);
    expect(schema.safeParse({ days: [{ date, visits: [{ ...visit, durationMinutes: 480 }] }] }).success).toBe(true);
  });
  it('does not accept retired lists, reason, transport fields or arbitrary activities', () => {
    const schema = createAiPlanSchema([], [date]);
    expect(schema.safeParse({ days: [], placements: [], recommendations: [] }).success).toBe(false);
    for (const extra of [{ reason: '추천 근거' }, { travelDurationMinutes: 10 }, { type: 'transport' }]) {
      expect(schema.safeParse({ days: [{ date, visits: [{ ...visit, ...extra }] }] }).success).toBe(false);
    }
  });
  it('uses HH:mm rather than a per-minute enum and requires positive dwell time', () => {
    const schema = createAiPlanSchema([], [date]);
    for (const durationMinutes of [0, -1, 1.5]) {
      expect(schema.safeParse({ days: [{ date, visits: [{ ...visit, durationMinutes }] }] }).success).toBe(false);
    }
    expect(schema.safeParse({ days: [{ date, visits: [{ ...visit, startTime: '24:00' }] }] }).success).toBe(false);
  });
  it('rejects a time violation without mutating dwell time', () => {
    const output = { days: [{ date, visits: [{ ...visit, startTime: '17:30', durationMinutes: 90 }] }] };
    expect(validateAiPlan(output, { ...plannerInput, additionalRequests: '매일 14~18시 사이에만 관광' })).toContainEqual({ issue: 'time_boundary', date, visitIndex: 0 });
    expect(output.days[0]?.visits[0]?.durationMinutes).toBe(90);
  });
});

const plannerInput: AiPlannerInput = {
  additionalRequests: '야경은 저녁에 보고 싶어요.',
  trip: { title: 'Paris', destination: '프랑스', regions: [], timezone: 'Europe/Paris', startDate: '2026-12-01', endDate: '2026-12-07', startPoint: null, endPoint: null, lodgings: [] },
  places: [], days: [{ date, startLodging: null, endLodging: null }],
};
function streamingFixture(debug: Record<string, unknown> = {}) {
  const adapter = new OpenAiPlannerAdapter(new ConfigService({
    OPENAI_API_KEY: 'test-key', OPENAI_TIMEOUT_MS: 1000, OPENAI_MAX_RETRIES: 0,
    OPENAI_MODEL: 'gpt-4.1-mini', OPENAI_MAX_OUTPUT_TOKENS: 20000, ...debug,
  }));
  const client = (adapter as unknown as { client: { responses: { stream: (...args: unknown[]) => unknown } } }).client;
  const on = vi.fn();
  const finalResponse = vi.fn().mockResolvedValue({
    status: 'completed', output: [{ type: 'web_search_call' }],
    output_parsed: { days: [{ date, visits: [visit] }] }, usage: { input_tokens: 10, output_tokens: 20 },
  });
  const stream = vi.spyOn(client.responses, 'stream').mockReturnValue({ on, finalResponse });
  return { adapter, stream, on, finalResponse };
}

describe('web-backed streaming generation', () => {
  it('captures exact inputs, raw JSON, parsing and validation without duplicating usage or hidden reasoning', async () => {
    const root = mkdtempSync(join(tmpdir(), 'tripus-adapter-trace-'));
    try {
      const generationId = randomUUID();
      const { adapter, finalResponse } = streamingFixture({ AI_PLANNER_DEBUG_ENABLED: true, AI_PLANNER_DEBUG_DIRECTORY: root });
      const output = { days: [{ date, visits: [visit] }] };
      finalResponse.mockResolvedValue({ id: 'response-debug', status: 'completed', model: 'actual-model', reasoning: { effort: 'medium' },
        output: [{ type: 'reasoning', encrypted_content: 'hidden-internal-data' }, { type: 'web_search_call', action: { type: 'search', query: 'hours', sources: [{ url: 'https://example.com' }] } },
          { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(output) }] }],
        output_parsed: output, usage: { input_tokens: 10, output_tokens: 20 } });
      await adapter.generate(plannerInput, { generationId, tripId: 'trip' });
      const files = readdirSync(join(root, generationId)).map((name) => readFileSync(join(root, generationId, name), 'utf8'));
      const response = JSON.parse(files.find((text) => text.includes('"stage": "generate.response"'))!) as unknown;
      expect(response).toMatchObject({ data: { rawOutputText: JSON.stringify(output), parsed: output, model: 'actual-model', reasoning: { effort: 'medium' }, usageRef: { event: 'ai.planner.call_usage' } } });
      const all = files.join('');
      expect(all).toContain('"generate.request"');
      expect(all).toContain('"review.request"');
      expect(all).toContain('"generate.validation"');
      expect(all).toContain('"compare.generate_review"');
      expect(all).not.toContain('hidden-internal-data');
      expect(all).not.toContain('input_tokens');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('retains partial raw text when SDK parsing fails without changing the failure policy', async () => {
    const root = mkdtempSync(join(tmpdir(), 'tripus-parse-trace-'));
    try {
      const generationId = randomUUID();
      const { adapter, on, finalResponse } = streamingFixture({ AI_PLANNER_DEBUG_ENABLED: true, AI_PLANNER_DEBUG_DIRECTORY: root });
      finalResponse.mockImplementation(() => {
        const listener = on.mock.calls[0]![1] as (event: unknown) => void;
        listener({ type: 'response.output_text.delta', delta: '{"days":[' });
        throw new SyntaxError('malformed JSON');
      });
      await expect(adapter.generate(plannerInput, { generationId, tripId: 'trip' })).rejects.toMatchObject({ reason: 'provider_failure' });
      const file = readdirSync(join(root, generationId)).find((name) => name.includes('generate.failure'))!;
      expect(JSON.parse(readFileSync(join(root, generationId, file), 'utf8')) as unknown).toMatchObject({ data: { rawOutputText: '{"days":[', errorName: 'SyntaxError' } });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('requires live search and JSON output with a shared cancellation deadline', async () => {
    const { adapter, stream } = streamingFixture();
    expect(await adapter.generate(plannerInput)).toMatchObject({ usage: { inputTokens: 20, outputTokens: 40 } });
    expect(stream).toHaveBeenCalledTimes(2);
    expect(stream.mock.calls[1]?.[0]).toMatchObject({ tool_choice: 'auto' });
    expect(stream.mock.calls[0]?.[0]).toMatchObject({
      tools: [{ type: 'web_search', external_web_access: true, user_location: { type: 'approximate' } }],
      tool_choice: 'required', include: ['web_search_call.action.sources'],
      text: { format: { type: 'json_schema' } },
    });
    const { input: messages } = stream.mock.calls[0]?.[0] as { input: Array<{ role: string; content: string }> };
    const payload: unknown = JSON.parse(messages.find((message) => message.role === 'user')!.content);
    expect(payload).toMatchObject({ additionalRequests: plannerInput.additionalRequests });
    const { input: reviewMessages } = stream.mock.calls[1]?.[0] as { input: Array<{ role: string; content: string }> };
    const reviewPayload: unknown = JSON.parse(reviewMessages.find((message) => message.role === 'user')!.content);
    expect(reviewPayload).toMatchObject({ request: { additionalRequests: plannerInput.additionalRequests }, draft: { days: [{ date, visits: [visit] }] } });
    expect(reviewMessages.find((message) => message.role === 'system')?.content).toContain('여행 일정의 최종 검토자');
    expect(reviewMessages.find((message) => message.role === 'system')?.content).toContain('해당 여행 연도·월의 공식 달력');
    const { text } = stream.mock.calls[0]?.[0] as { text: { format: { schema: unknown } } };
    expect(JSON.stringify(text.format.schema)).not.toMatch(/"(reason|activities|placements|recommendations|unplaced|savedRecommendations|placeDescriptions|position|travelMethod|travelDurationMinutes)"/);
    expect(JSON.stringify(text.format.schema)).not.toMatch(/minItems|maxItems/);
    expect(text.format.schema).toMatchObject({ properties: { days: { type: 'array' } }, required: ['days'] });
    expect((stream.mock.calls[0]?.[1] as { signal: AbortSignal }).signal).toBeInstanceOf(AbortSignal);
    expect((stream.mock.calls[1]?.[1] as { signal: AbortSignal }).signal).toBe((stream.mock.calls[0]?.[1] as { signal: AbortSignal }).signal);
  });

  it('keeps the usable draft when the final review pass fails', async () => {
    const { adapter, stream, finalResponse } = streamingFixture();
    finalResponse
      .mockResolvedValueOnce({
        status: 'completed', output: [{ type: 'web_search_call' }],
        output_parsed: { days: [{ date, visits: [visit] }] }, usage: { input_tokens: 10, output_tokens: 20 },
      })
      .mockRejectedValueOnce(new Error('review unavailable'));

    await expect(adapter.generate(plannerInput)).resolves.toMatchObject({
      days: [{ date, visits: [visit] }], usage: { inputTokens: 10, outputTokens: 20 },
    });
    expect(stream).toHaveBeenCalledTimes(2);
  });

  it('rejects an invalid review and includes its tokens when falling back', async () => {
    const { adapter, finalResponse } = streamingFixture();
    finalResponse.mockResolvedValueOnce({ status: 'completed', output: [], output_parsed: { days: [{ date, visits: [visit] }] }, usage: { input_tokens: 10, output_tokens: 20 } })
      .mockResolvedValueOnce({ status: 'completed', output: [], output_parsed: { days: [] }, usage: { input_tokens: 30, output_tokens: 40 } });
    await expect(adapter.generate(plannerInput)).resolves.toMatchObject({ days: [{ date, visits: [visit] }], usage: { inputTokens: 40, outputTokens: 60 } });
  });

  it('logs per-call billing inputs and carries bounded search metadata into review', async () => {
    const { adapter, stream, finalResponse } = streamingFixture();
    const log = vi.spyOn(logs, 'writeStructuredLog');
    try {
      finalResponse.mockResolvedValue({ id: 'response-1', model: 'model-snapshot', status: 'completed', output: [{ type: 'web_search_call', action: { type: 'search', query: 'opening hours', sources: [{ url: 'https://example.com' }] } }], output_parsed: { days: [{ date, visits: [visit] }] }, usage: { input_tokens: 10, input_tokens_details: { cached_tokens: 5 }, output_tokens: 20, output_tokens_details: { reasoning_tokens: 4 }, total_tokens: 30 } });
      await adapter.generate(plannerInput);
      const messages = (stream.mock.calls[1]![0] as { input: Array<{ role: string; content: string }> }).input;
      const payload = JSON.parse(messages.find((message) => message.role === 'user')!.content) as { searchContext: string[] };
      expect(payload.searchContext[0]).toContain('https://example.com');
      expect(log).toHaveBeenCalledWith('info', 'ai.planner.call_usage', expect.objectContaining({ pass: 'review', model: 'model-snapshot', responseId: 'response-1', webSearchCalls: 1, usageKnown: true, usage: { input_tokens: 10, input_tokens_details: { cached_tokens: 5 }, output_tokens: 20, output_tokens_details: { reasoning_tokens: 4 }, total_tokens: 30 } }));
    } finally { log.mockRestore(); }
  });

  it('retains usage from a terminal stream event if review transport later fails', async () => {
    const { adapter, on, finalResponse } = streamingFixture();
    finalResponse.mockResolvedValueOnce({ status: 'completed', output: [], output_parsed: { days: [{ date, visits: [visit] }] }, usage: { input_tokens: 10, output_tokens: 20 } })
      .mockImplementationOnce(() => {
        const listener = on.mock.calls[1]![1] as (event: unknown) => void;
        listener({ type: 'response.completed', response: { id: 'review-usage', status: 'completed', usage: { input_tokens: 30, output_tokens: 40 } } });
        throw new Error('stream disconnected');
      });
    await expect(adapter.generate(plannerInput)).resolves.toMatchObject({ usage: { inputTokens: 40, outputTokens: 60 } });
  });

  it('passes draft errors to review and accepts a valid repair without truncation', async () => {
    const { adapter, stream, finalResponse } = streamingFixture();
    const request = { ...plannerInput, additionalRequests: '매일 14~18시 사이에만 관광' };
    const response = (startTime: string) => ({ status: 'completed', output: [], output_parsed: { days: [{ date, visits: [{ ...visit, startTime }] }] }, usage: { input_tokens: 10, output_tokens: 20 } });
    finalResponse.mockResolvedValueOnce(response('17:30')).mockResolvedValueOnce(response('14:00'));
    await expect(adapter.generate(request)).resolves.toMatchObject({ days: [{ visits: [{ startTime: '14:00', durationMinutes: 120 }] }] });
    const messages = (stream.mock.calls[1]![0] as { input: Array<{ role: string; content: string }> }).input;
    expect(JSON.parse(messages.find((message) => message.role === 'user')!.content)).toMatchObject({ validationIssues: [{ issue: 'time_boundary', date, visitIndex: 0 }] });
  });

  it('fails when both passes are invalid', async () => {
    const { adapter, finalResponse } = streamingFixture();
    finalResponse.mockResolvedValue({ status: 'completed', output: [], output_parsed: { days: [] }, usage: { input_tokens: 10, output_tokens: 20 } });
    await expect(adapter.generate(plannerInput)).rejects.toMatchObject({ reason: 'invalid_output', details: { issue: 'no_valid_plan', calls: [{ pass: 'generate' }, { pass: 'review' }] } });
  });

  it('does not fallback to an invalid draft after a review failure', async () => {
    const { adapter, finalResponse } = streamingFixture();
    finalResponse.mockResolvedValueOnce({ status: 'completed', output: [], output_parsed: { days: [] } }).mockRejectedValueOnce(new Error('offline'));
    await expect(adapter.generate(plannerInput)).rejects.toMatchObject({ reason: 'invalid_output' });
  });

  it('skips review when a valid draft leaves insufficient time', async () => {
    vi.useFakeTimers();
    try {
      const { adapter, stream, finalResponse } = streamingFixture();
      finalResponse.mockImplementation(() => {
        vi.setSystemTime(Date.now() + 850);
        return Promise.resolve({ status: 'completed', output: [], output_parsed: { days: [{ date, visits: [visit] }] }, usage: { input_tokens: 10, output_tokens: 20 } });
      });
      await expect(adapter.generate(plannerInput)).resolves.toMatchObject({ usage: { inputTokens: 10, outputTokens: 20 } });
      expect(stream).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

  it('aborts at the total deadline and preserves the last known search progress in timeout details', async () => {
    vi.useFakeTimers();
    try {
      const { adapter, stream, on, finalResponse } = streamingFixture();
      finalResponse.mockImplementation(() => {
        const listener = on.mock.calls[0]![1] as (event: unknown) => void;
        listener({ type: 'response.created', response: { id: 'response-test' } });
        listener({ type: 'response.web_search_call.completed' });
        const { signal } = stream.mock.calls[0]![1] as { signal: AbortSignal };
        return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
      });
      const assertion = expect(adapter.generate(plannerInput)).rejects.toMatchObject({
        reason: 'timeout', details: { responseId: 'response-test', phase: 'web_search', timeoutMs: 1000, elapsedMs: 1000, completedSearches: 1 },
      });
      await vi.advanceTimersByTimeAsync(1000);
      await assertion;
      expect(stream).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('distinguishes output exhaustion from timeout and retains token usage', async () => {
    const { adapter, finalResponse } = streamingFixture();
    finalResponse.mockResolvedValue({ status: 'incomplete', output: [], incomplete_details: { reason: 'max_output_tokens' }, usage: { input_tokens: 100, output_tokens: 20000 } });
    await expect(adapter.generate(plannerInput)).rejects.toMatchObject({ reason: 'output_limit', details: { maxOutputTokens: 20000, usage: { output_tokens: 20000 } } });
  });

  it('keeps provider errors distinct from timeout and clears the deadline', async () => {
    const { adapter, finalResponse } = streamingFixture();
    finalResponse.mockRejectedValue(new Error('connection lost'));
    await expect(adapter.generate(plannerInput)).rejects.toMatchObject({ reason: 'provider_failure', details: { phase: 'connecting' } });
  });
});


describe('request-aware plan validity', () => {
  const plan = { days: [{ date, visits: [visit] }] };
  it.each([
    { days: [] }, { days: [{ date, visits: [] }] },
    { days: [plan.days[0], plan.days[0]] },
    { days: [{ date, visits: [{ ...visit, durationMinutes: 0 }] }] },
    { days: [{ date, visits: [{ ...visit, placeName: '점심 식사' }] }] },
    { days: [{ date, visits: [visit, { ...visit, startTime: '10:00' }] }] },
  ])('rejects incomplete, duplicate, empty or overlapping visits: %j', (output) => {
    expect(validateAiPlan(output as typeof plan, plannerInput).length).toBeGreaterThan(0);
  });
  it('checks missing dates and does not confuse a middle date with travel boundaries', () => {
    expect(validateAiPlan(plan, { ...plannerInput, trip: { ...plannerInput.trip, startPoint: { name: 'Airport', address: null, latitude: 0, longitude: 0, time: '18:00' } } })).toEqual([]);
    expect(validateAiPlan(plan, { ...plannerInput, days: [...plannerInput.days, { date: '2026-12-04', startLodging: null, endLodging: null }] })).toContainEqual({ issue: 'missing_date', date: '2026-12-04' });
  });
  it('enforces actual first and last day boundary times', () => {
    const point = { name: 'Airport', address: null, latitude: 0, longitude: 0, time: '10:00' };
    for (const trip of [
      { ...plannerInput.trip, startDate: date, startPoint: point },
      { ...plannerInput.trip, endDate: date, endPoint: point },
    ]) {
      expect(validateAiPlan(plan, { ...plannerInput, trip })).toContainEqual({ issue: 'time_boundary', date, visitIndex: 0 });
    }
  });
  it('permits an empty day only when explicit boundaries leave no activity time', () => {
    const point = { name: 'Airport', address: null, latitude: 0, longitude: 0, time: '18:00' };
    const input = { ...plannerInput, trip: { ...plannerInput.trip, startDate: date, endDate: date, startPoint: point, endPoint: { ...point, time: '17:00' } } };
    expect(validateAiPlan({ days: [{ date, visits: [] }] }, input)).toEqual([]);
    expect(validateAiPlan(plan, input)).toContainEqual({ issue: 'time_boundary', date, visitIndex: 0 });
  });
  it('does not count app-managed lodging or airport visits as tourism', () => {
    expect(validateAiPlan({ days: [{ date, visits: [{ ...visit, savedPlaceId }] }] }, { ...plannerInput, places: [{ id: savedPlaceId, name: 'Hotel', address: null, latitude: 0, longitude: 0, tag: 'lodging', preference: 'normal', note: null }], trip: { ...plannerInput.trip, lodgings: [{ savedPlaceId, name: 'Hotel', address: null, latitude: 0, longitude: 0 }] } })).toContainEqual({ issue: 'boundary_visit', date, visitIndex: 0 });
  });
});

describe('resolved validation and bounded repair', () => {
  it('accepts server-side usage metadata while validating the AI days schema', () => {
    expect(validateAiPlan({ days: [{ date, visits: [visit] }], usage: { inputTokens: 1, outputTokens: 2 } }, plannerInput)).toEqual([]);
  });
  const context = (assess: NonNullable<import('../domain/ai-planner.port').AiPlannerContext['assess']>) => ({ generationId: 'test',tripId:'trip',assess });
  it('passes real-place errors to repair and revalidates the result', async () => {
    const {adapter,stream}=streamingFixture({OPENAI_TIMEOUT_MS:600000});
    const assess=vi.fn().mockResolvedValueOnce({issues:[{issue:'OUTSIDE_OPENING_HOURS',severity:'error',date,visitIndex:0}],resolvedVisits:[]}).mockResolvedValueOnce({issues:[],resolvedVisits:[]});
    await adapter.generate(plannerInput,context(assess));
    expect(assess).toHaveBeenCalledTimes(2);expect(stream).toHaveBeenCalledTimes(2);
    const request=stream.mock.calls[1]![0] as {input:Array<{content:string}>};
    expect(JSON.parse(request.input[1]!.content)).toMatchObject({validationIssues:[{issue:'OUTSIDE_OPENING_HOURS'}],semanticReview:plannerInput.additionalRequests});
  });
  it('never adopts a repair with new errors or falls back to an invalid draft', async () => {
    const {adapter,stream}=streamingFixture({OPENAI_TIMEOUT_MS:600000});
    const assess=vi.fn().mockResolvedValueOnce({issues:[{issue:'DUPLICATE_RESOLVED_PLACE',severity:'error',date}],resolvedVisits:[]}).mockResolvedValueOnce({issues:[{issue:'MISSING_MEAL',severity:'error',date}],resolvedVisits:[]});
    await expect(adapter.generate(plannerInput,context(assess))).rejects.toMatchObject({reason:'invalid_output'});
    expect(stream).toHaveBeenCalledTimes(2);
  });
  it('falls back only to a draft already valid against resolved metadata', async () => {
    const {adapter,finalResponse}=streamingFixture({OPENAI_TIMEOUT_MS:600000});
    finalResponse.mockResolvedValueOnce({status:'completed',output:[],output_parsed:{days:[{date,visits:[visit]}]},usage:{input_tokens:1,output_tokens:2}}).mockRejectedValueOnce(new Error('transport'));
    const assess=vi.fn().mockResolvedValue({issues:[],resolvedVisits:[]});
    await expect(adapter.generate(plannerInput,context(assess))).resolves.toMatchObject({days:[{date,visits:[visit]}],usage:{inputTokens:1,outputTokens:2}});
  });
  it('skips full review when objective validation is clear and there is no semantic request', async () => {
    const {adapter,stream}=streamingFixture({OPENAI_TIMEOUT_MS:600000});
    await adapter.generate({...plannerInput,additionalRequests:null},context(()=>Promise.resolve({issues:[],resolvedVisits:[]})));
    expect(stream).toHaveBeenCalledTimes(1);
  });
});

describe('localized correction boundaries', () => {
  it('rejects changes to an unrelated healthy date during objective-only repair', async () => {
    const nextDate='2026-12-04';
    const {adapter,finalResponse}=streamingFixture({OPENAI_TIMEOUT_MS:600000});
    const original={days:[{date,visits:[visit]},{date:nextDate,visits:[visit]}]};
    finalResponse.mockResolvedValueOnce({status:'completed',output:[],output_parsed:original}).mockResolvedValueOnce({status:'completed',output:[],output_parsed:{days:[original.days[0],{date:nextDate,visits:[{...visit,startTime:'12:00'}]}]}});
    const assess=vi.fn().mockResolvedValueOnce({issues:[{issue:'OUTSIDE_OPENING_HOURS',severity:'error',date}],resolvedVisits:[]}).mockResolvedValueOnce({issues:[],resolvedVisits:[]});
    const input={...plannerInput,additionalRequests:null,days:[...plannerInput.days,{date:nextDate,startLodging:null,endLodging:null}]};
    await expect(adapter.generate(input,{generationId:'test',tripId:'trip',assess})).rejects.toMatchObject({reason:'invalid_output'});
  });
});

describe('time correction and identity-aware correction integration', () => {
 it.each([false,true])('keeps semantic Review policy after successful server correction: additional request %s', async (semantic) => {
  const {adapter,stream,finalResponse}=streamingFixture({OPENAI_TIMEOUT_MS:600000});
  const corrected={days:[{date,visits:[{...visit,startTime:'13:00'}]}]};
  const resolvedVisits=[{date,visitIndex:0,visitId:'one',place:{googlePlaceId:'real',name:visit.placeName,latitude:25,longitude:121}}];
  const assess=vi.fn().mockResolvedValue({issues:[],resolvedVisits});
  const correctTimes=vi.fn().mockResolvedValue({plan:corrected,assessment:{issues:[],resolvedVisits}});
  finalResponse.mockResolvedValueOnce({status:'completed',output:[],output_parsed:{days:[{date,visits:[visit]}]}}).mockResolvedValueOnce({status:'completed',output:[],output_parsed:{days:[{date,visits:[{...corrected.days[0]!.visits[0],sourceVisitId:'one',placeAction:'preserve',requestEvidence:null}]}]}});
  const result=await adapter.generate({...plannerInput,additionalRequests:semantic?'자연 중심':null},{generationId:'test',tripId:'trip',assess,correctTimes});
  expect(correctTimes).toHaveBeenCalledTimes(semantic?2:1);expect(stream).toHaveBeenCalledTimes(semantic?2:1);
  expect(result.days[0]!.visits[0]!.startTime).toBe('13:00');
  if(semantic) expect(assess).toHaveBeenLastCalledWith(expect.anything(),expect.objectContaining({identities:[{date,visitIndex:0,sourceVisitId:'one',action:'preserve'}]}));
 });
 it.each([true,false])('revalidates Repair after bounded time correction without a third AI call: corrected %s',async(canCorrect)=>{
  const {adapter,stream,finalResponse}=streamingFixture({OPENAI_TIMEOUT_MS:600000});
  const original={days:[{date,visits:[visit]}]};
  const repaired={days:[{date,visits:[{...visit,placeName:'Matched Park',startTime:'12:00'}]}]};
  const corrected={days:[{date,visits:[{...repaired.days[0]!.visits[0]!,startTime:'13:00'}]}]};
  const resolvedVisits=[{date,visitIndex:0,visitId:'one',place:null}];
  const initial={issues:[{issue:'PLACE_MATCH_FAILED',severity:'error' as const,date,visitIndex:0}],resolvedVisits};
  const remaining={issues:[{issue:'INSUFFICIENT_TRAVEL_TIME',severity:'error' as const,date,visitIndex:0}],resolvedVisits};
  const assess=vi.fn().mockResolvedValueOnce(initial).mockResolvedValueOnce(remaining);
  const correctTimes=vi.fn().mockResolvedValueOnce({plan:original,assessment:initial}).mockResolvedValueOnce({plan:canCorrect?corrected:repaired,assessment:{issues:canCorrect?[]:remaining.issues,resolvedVisits}});
  finalResponse.mockResolvedValueOnce({status:'completed',output:[],output_parsed:original}).mockResolvedValueOnce({status:'completed',output:[],output_parsed:{days:[{date,visits:[{...repaired.days[0]!.visits[0],sourceVisitId:'one',placeAction:'replace',requestEvidence:null}]}]}});
  const operation=adapter.generate(plannerInput,{generationId:'test',tripId:'trip',assess,correctTimes});
  if(canCorrect) expect((await operation).days).toEqual(corrected.days);
  else await expect(operation).rejects.toMatchObject({reason:'invalid_output'});
  expect(stream).toHaveBeenCalledTimes(2);
  expect(correctTimes).toHaveBeenNthCalledWith(2,repaired,expect.objectContaining(remaining),expect.objectContaining({signal:expect.any(AbortSignal) as unknown}));
 });
 it('rejects a missing correction identity instead of accepting a parseable plan', async()=>{
  const {adapter,stream}=streamingFixture({OPENAI_TIMEOUT_MS:600000});
  const assess=vi.fn().mockResolvedValue({issues:[{issue:'PLACE_MATCH_FAILED',severity:'error',date,visitIndex:0}],resolvedVisits:[{date,visitIndex:0,visitId:'one',place:null}]});
  const correctTimes=vi.fn<NonNullable<AiPlannerContext['correctTimes']>>((plan,assessment)=>Promise.resolve({plan,assessment}));
  await expect(adapter.generate(plannerInput,{generationId:'test',tripId:'trip',assess,correctTimes})).rejects.toMatchObject({reason:'invalid_output'});
  expect(stream).toHaveBeenCalledTimes(2);expect(assess).toHaveBeenCalledTimes(1);expect(correctTimes).toHaveBeenCalledTimes(1);
 });
});
it('records a failed correction gate separately from an unexecuted physical assessment',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'tripus-gate-status-'));
 const generationId=randomUUID();
 try {
  const {adapter,finalResponse}=streamingFixture({OPENAI_TIMEOUT_MS:600000,AI_PLANNER_DEBUG_ENABLED:true,AI_PLANNER_DEBUG_DIRECTORY:directory});
  finalResponse.mockResolvedValueOnce({status:'completed',output:[],output_parsed:{days:[{date,visits:[visit]}]}}).mockResolvedValueOnce({status:'completed',output:[],output_parsed:{days:[{date,visits:[{...visit,sourceVisitId:null,placeAction:'preserve',requestEvidence:null}]}]}});
  const assess=vi.fn().mockResolvedValue({issues:[{issue:'PLACE_MATCH_FAILED',severity:'error',date,visitIndex:0}],resolvedVisits:[{date,visitIndex:0,visitId:'one',place:null}]});
  await expect(adapter.generate(plannerInput,{generationId,tripId:'trip',assess})).rejects.toMatchObject({reason:'invalid_output'});
  const records=readdirSync(join(directory,generationId)).filter(f=>/^\d{4}-/.test(f)).map(f=>JSON.parse(readFileSync(join(directory,generationId,f),'utf8')) as {stage:string;data:unknown});
  expect(records.find(r=>r.stage==='correction.gate')?.data).toMatchObject({status:'completed',passed:false});
  expect(records.find(r=>r.stage==='repair.assessment_status')?.data).toMatchObject({status:'not_executed',reason:'correction_gate_failed'});
  expect(records.find(r=>r.stage==='correction.assessment_comparison')?.data).toMatchObject({newErrorsKnown:false,original:[{status:'unverified'}]});
  expect(assess).toHaveBeenCalledTimes(1);
 }finally{rmSync(directory,{recursive:true,force:true});}
});
