import { compareAssessments } from '../domain/assessment-comparison';
import type { AiPlannerInput, AiPlannerOutput } from '../domain/ai-planner.port';
import type { AssessPlan, PlanAssessment, PlanValidationContext } from '../domain/plan-validation';
import { openingHoursIssue } from '../domain/plan-validation';
import { validateAiPlan } from '../domain/ai-plan-schema';
import { requestedDailyTimeWindow } from '../domain/requested-daily-time-window';
import { tracePlanner } from '../debug/planner-trace';

const minute = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));
const clock = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
export interface FixedInterval { date: string; start: number; end: number }
const timeError = (code: string) => ['OUTSIDE_OPENING_HOURS', 'INSUFFICIENT_TRAVEL_TIME', 'overlap', 'time_boundary'].includes(code);

/** A route is affected when departure or available arrival time changes, even with stable POI IDs. */
export function timeCorrectionImpact(before: AiPlannerOutput, after: AiPlannerOutput, legs: NonNullable<PlanAssessment['routeLegs']>) {
  return legs.filter((leg) => {
    const oldDay = before.days.find((d) => d.date === leg.date), newDay = after.days.find((d) => d.date === leg.date);
    if (!oldDay || !newDay) return true;
    const ordered = oldDay.visits.map((v, index) => ({ v, index })).sort((a, b) => a.v.startTime.localeCompare(b.v.startTime));
    const position = leg.visitIndex === oldDay.visits.length ? ordered.length : ordered.findIndex((n) => n.index === leg.visitIndex);
    const originIndex = ordered[position - 1]?.index;
    const oldOrigin = originIndex === undefined ? undefined : oldDay.visits[originIndex];
    const newOrigin = originIndex === undefined ? undefined : newDay.visits[originIndex];
    const originChanged = oldOrigin && newOrigin ? minute(oldOrigin.startTime) + oldOrigin.durationMinutes !== minute(newOrigin.startTime) + newOrigin.durationMinutes : oldOrigin !== newOrigin;
    return originChanged || oldDay.visits[leg.visitIndex]?.startTime !== newDay.visits[leg.visitIndex]?.startTime;
  });
}

/** Correct independent dates and retain accepted dates even if a later date cannot fit. */
export async function correctPlanTimes(original: AiPlannerOutput, assessment: PlanAssessment, input: AiPlannerInput,
  assess: AssessPlan, context: PlanValidationContext, fixed: FixedInterval[] = []) {
  let current = { plan: original, assessment };
  for (const day of original.days) {
    current = await correctDateTimes(current.plan, current.assessment, input, assess, context, fixed, day.date);
  }
  return current;
}

/** Bounded beam search over legal minute slots, followed by actual departure-dependent reassessment. */
async function correctDateTimes(original: AiPlannerOutput, assessment: PlanAssessment, input: AiPlannerInput,
  assess: AssessPlan, context: PlanValidationContext, fixed: FixedInterval[], targetDate: string) {
  const unchanged = { plan: original, assessment };
  const issues = [...validateAiPlan(original, input), ...assessment.issues.filter((i) => i.severity === 'error')];
  if (!issues.length || !assessment.routeLegs) return unchanged;
  const eligibleDates = new Set(original.days.filter((day) => {
    const local = issues.filter((i) => i.date === day.date);
    return day.date === targetDate && local.length > 0 && local.every((i) => timeError(i.issue));
  }).map((day) => day.date));
  if (issues.some((i) => !i.date) || !eligibleDates.size) {
    tracePlanner('server.time_correction_skipped', { date: targetDate, reason: issues.some((i) => !i.date) ? 'unscoped_error' : 'no_time_only_date', issues: issues.filter((i) => i.date === targetDate) });
    return unchanged;
  }
  const window = requestedDailyTimeWindow(input.additionalRequests);
  // A date-specific appointment is not a trip-wide activity window. Leave ambiguous fixed-time intent to AI.
  if (!window && /\d{1,2}:\d{2}|\d{1,2}\s*시/.test(input.additionalRequests ?? '')) return unchanged;
  let basis = assessment;
  for (let attempt = 0; attempt < 2; attempt++) {
    context.signal.throwIfAborted();
    if (context.deadlineMs - Date.now() < 5_000) return unchanged;
    const candidate: AiPlannerOutput = { days: original.days.map((d) => ({ ...d, visits: d.visits.map((v) => ({ ...v })) })) };
    for (const day of candidate.days) {
      if (!eligibleDates.has(day.date)) continue;
      const legs = basis.routeLegs?.filter((l) => l.date === day.date) ?? [];
      const nodes = day.visits.map((v, index) => ({ v, index })).sort((a, b) => a.v.startTime.localeCompare(b.v.startTime));
      const frozen = new Set<number>();
      for (const leg of legs.filter((l) => l.durationMinutes === null)) {
        const position = leg.visitIndex === day.visits.length ? nodes.length : nodes.findIndex((n) => n.index === leg.visitIndex);
        if (nodes[position]) frozen.add(nodes[position].index);
        if (nodes[position - 1]) frozen.add(nodes[position - 1]!.index);
      }
      tracePlanner('server.time_correction_scope', { date: day.date, frozenForUnknownRoutes: [...frozen], unknownRoutes: legs.filter((l) => l.durationMinutes === null) });
      const lower = Math.max(window ? minute(window.startTime) : 0, day.date === input.trip.startDate && input.trip.startPoint?.time ? minute(input.trip.startPoint.time) : 0);
      const upper = Math.min(window ? minute(window.endTime) : 1440, day.date === input.trip.endDate && input.trip.endPoint?.time ? minute(input.trip.endPoint.time) : 1440);
      let states: Array<{ end: number; cost: number; times: number[] }> = [{ end: lower, cost: 0, times: [] }];
      for (const { v, index } of nodes) {
        context.signal.throwIfAborted();
        if (context.deadlineMs - Date.now() < 5_000) return unchanged;
        const old = minute(v.startTime), duration = v.durationMinutes;
        const place = assessment.resolvedVisits.find((r) => r.date === day.date && r.visitIndex === index)?.place;
        const note = input.places.find((p) => p.id === v.savedPlaceId)?.note ?? '';
        const immovable = /예약|고정|확정|reservation|booked|fixed time/i.test(`${v.description} ${note}`);
        const meal = v.mealType === 'lunch' ? [660, 840] : v.mealType === 'dinner' ? [1020, 1260] : v.mealType === 'breakfast' ? [420, 660] : [0, 1440];
        const slots: number[] = [];
        for (let start = Math.max(lower, meal[0]!); start + duration <= Math.min(upper, meal[1]!); start++) {
          if ((immovable || frozen.has(index)) && start !== old) continue;
          if (fixed.some((f) => f.date === day.date && start < f.end && start + duration > f.start)) continue;
          const hours = place ? openingHoursIssue(day.date, clock(start), duration, place) : null;
          if (hours?.severity === 'error' || (start !== old && (!place || hours?.severity === 'unknown'))) continue;
          slots.push(start);
        }
        const gap = legs.find((l) => l.visitIndex === index)?.durationMinutes ?? 0;
        const next: typeof states = [];
        for (const start of slots) {
          const previous = states.filter((s) => s.end + gap <= start).sort((a, b) => a.cost - b.cost)[0];
          if (previous) next.push({ end: start + duration, cost: previous.cost + (start === old ? 0 : nodes.length * 1440 + 1 + Math.abs(start - old)), times: [...previous.times, start] });
        }
        // Keep a Pareto frontier: an earlier end can be more useful than a cheaper later schedule.
        next.sort((a, b) => a.end - b.end);
        let best = Infinity;
        const frontier = next.filter((s) => { if (s.cost >= best) return false; best = s.cost; return true; });
        states = frontier.length <= 64 ? frontier : frontier.filter((_, i) => i === 0 || i === frontier.length - 1 || i % Math.ceil(frontier.length / 62) === 0);
        if (!states.length) break;
      }
      const lastLeg = legs.find((l) => l.visitIndex === day.visits.length)?.durationMinutes ?? 0;
      const best = states.filter((s) => s.times.length === nodes.length && s.end + lastLeg <= upper).sort((a, b) => a.cost - b.cost)[0];
      if (!best) { tracePlanner('server.time_correction_skipped', { date: day.date, reason: 'bounded_search_no_candidate', frozenForUnknownRoutes: [...frozen], unknownOpeningHours: nodes.filter(({ v, index }) => { const p = assessment.resolvedVisits.find((r) => r.date === day.date && r.visitIndex === index)?.place; return !p || openingHoursIssue(day.date, v.startTime, v.durationMinutes, p)?.severity === 'unknown'; }).map((n) => n.index) }); continue; }
      nodes.forEach(({ v }, i) => { v.startTime = clock(best.times[i]!); });
    }
    if (JSON.stringify(candidate.days) === JSON.stringify(original.days)) break;
    const identities = assessment.resolvedVisits.map((r) => ({ date: r.date, visitIndex: r.visitIndex, sourceVisitId: r.visitId ?? null, action: 'preserve' as const }));
    const result = await assess(candidate, { ...context, identities });
    const errors = [...validateAiPlan(candidate, input), ...result.issues.filter((i) => i.severity === 'error')];
    const changedDates = new Set(candidate.days.filter((d) => JSON.stringify(d) !== JSON.stringify(original.days.find((old) => old.date === d.date))).map((d) => d.date));
    const changedVisits = candidate.days.flatMap((day) => day.visits.flatMap((v, visitIndex) => { const old = original.days.find((d) => d.date === day.date)?.visits[visitIndex]; return old && (old.startTime !== v.startTime || old.durationMinutes !== v.durationMinutes) ? [{ date: day.date, visitIndex, before: old.startTime, after: v.startTime, durationMinutes: v.durationMinutes }] : []; }));
    const unverifiedHours = result.issues.filter((i) => i.issue === 'OPENING_HOURS_UNKNOWN' && changedVisits.some((v) => v.date === i.date && v.visitIndex === i.visitIndex));
    const affectedLegs = timeCorrectionImpact(original, candidate, [...(assessment.routeLegs ?? []), ...(result.routeLegs ?? [])]);
    const unverifiedRoutes = result.issues.filter((i) => i.issue === 'ROUTE_UNKNOWN' && affectedLegs.some((l) => l.date === i.date && l.visitIndex === i.visitIndex));
    const worsened = result.issues.filter((i) => i.severity === 'error' && i.issue === 'INSUFFICIENT_TRAVEL_TIME' && assessment.issues.some((old) => old.issue === i.issue && old.date === i.date && old.visitIndex === i.visitIndex && Number(i.evidence?.insufficientMinutes) > Number(old.evidence?.insufficientMinutes)));
    const comparison = compareAssessments(assessment, result);
    const originalStructural = validateAiPlan(original, input);
    const newStructural = validateAiPlan(candidate, input).filter((i) => !originalStructural.some((old) => JSON.stringify(old) === JSON.stringify(i)));
    const accepted = !worsened.length && !unverifiedHours.length && !comparison.newErrors.length && !newStructural.length && !unverifiedRoutes.length
      && !errors.some((i) => i.date && changedDates.has(i.date));
    tracePlanner('server.time_correction', { attempt: attempt + 1, before: original, candidate, accepted, issues: errors, unverifiedRoutes, unverifiedHours, changedVisits, affectedLegs, worsened, comparison: compareAssessments(assessment, result) });
    if (unverifiedRoutes.length || unverifiedHours.length) return unchanged;
    if (accepted) return { plan: candidate, assessment: result };
    if (errors.some((i) => !timeError(i.issue))) break;
    basis = result;
  }
  return unchanged;
}
