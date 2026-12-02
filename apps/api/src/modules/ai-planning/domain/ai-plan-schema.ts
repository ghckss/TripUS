import { z } from 'zod';
import { isGenericActivityName } from './ai-planner-place';
import type { AiPlannerInput, AiPlannerOutput } from './ai-planner.port';
import { requestedDailyTimeWindow } from './requested-daily-time-window';

const timeMinutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));

export type PlanValidationIssue = { issue: string; date?: string; visitIndex?: number };

/** Structural validation belongs to the schema; cross-visit and request constraints belong here. */
export function validateAiPlan(output: AiPlannerOutput, input: AiPlannerInput): PlanValidationIssue[] {
  const parsed = createAiPlanSchema(input.places.map((place) => place.id), input.days.map((day) => day.date)).safeParse({ days: output.days });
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
