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

/** Bounded beam search over legal minute slots, followed by actual departure-dependent reassessment. */
export async function correctPlanTimes(original: AiPlannerOutput, assessment: PlanAssessment, input: AiPlannerInput,
  assess: AssessPlan, context: PlanValidationContext, fixed: FixedInterval[] = []) {
  const unchanged = { plan: original, assessment };
  const issues = [...validateAiPlan(original, input), ...assessment.issues.filter((i) => i.severity === 'error')];
  if (!issues.length || issues.some((i) => !timeError(i.issue)) || !assessment.routeLegs) return unchanged;
  const window = requestedDailyTimeWindow(input.additionalRequests);
  // A date-specific appointment is not a trip-wide activity window. Leave ambiguous fixed-time intent to AI.
  if (!window && /\d{1,2}:\d{2}|\d{1,2}\s*시/.test(input.additionalRequests ?? '')) return unchanged;
  let basis = assessment;
  for (let attempt = 0; attempt < 2; attempt++) {
    context.signal.throwIfAborted();
    if (context.deadlineMs - Date.now() < 5_000) return unchanged;
    const candidate: AiPlannerOutput = { days: original.days.map((d) => ({ ...d, visits: d.visits.map((v) => ({ ...v })) })) };
    let feasible = true;
    for (const day of candidate.days) {
      if (!issues.some((i) => i.date === day.date)) continue;
      const legs = basis.routeLegs?.filter((l) => l.date === day.date) ?? [];
      if (legs.some((l) => l.durationMinutes === null)) { feasible = false; break; }
      const nodes = day.visits.map((v, index) => ({ v, index })).sort((a, b) => a.v.startTime.localeCompare(b.v.startTime));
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
          if (immovable && start !== old) continue;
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
      if (!best) { feasible = false; break; }
      nodes.forEach(({ v }, i) => { v.startTime = clock(best.times[i]!); });
    }
    if (!feasible || JSON.stringify(candidate.days) === JSON.stringify(original.days)) break;
    const identities = assessment.resolvedVisits.map((r) => ({ date: r.date, visitIndex: r.visitIndex, sourceVisitId: r.visitId ?? null, action: 'preserve' as const }));
    const result = await assess(candidate, { ...context, identities });
    const errors = [...validateAiPlan(candidate, input), ...result.issues.filter((i) => i.severity === 'error')];
    const changedDates = new Set(candidate.days.filter((d) => JSON.stringify(d) !== JSON.stringify(original.days.find((old) => old.date === d.date))).map((d) => d.date));
    const unverifiedRoutes = result.issues.filter((i) => i.issue === 'ROUTE_UNKNOWN' && i.date && changedDates.has(i.date));
    tracePlanner('server.time_correction', { attempt: attempt + 1, before: original, candidate, accepted: errors.length === 0 && unverifiedRoutes.length === 0, issues: errors, unverifiedRoutes, comparison: compareAssessments(assessment, result) });
    if (unverifiedRoutes.length) return unchanged;
    if (!errors.length) return { plan: candidate, assessment: result };
    if (errors.some((i) => !timeError(i.issue))) break;
    basis = result;
  }
  return unchanged;
}
