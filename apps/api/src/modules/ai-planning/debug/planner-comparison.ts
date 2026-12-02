import type { AiMealType, AiPlannerOutput } from '../domain/ai-planner.port';

export interface DebugVisit {
  date: string;
  position: number;
  placeName: string;
  /** The exact AI name before matching; diagnostic provenance only. */
  sourceName?: string;
  sourceMealType?: AiMealType | null;
  description?: string | null;
  savedPlaceId?: string | null;
  startTime?: string | null;
  durationMinutes?: number | null;
  /** undefined means the storage representation does not retain mealType. */
  mealType?: AiMealType | null;
  kind: 'visit' | 'lodging' | 'boundary';
}
export interface DebugPlan { dates: string[]; visits: DebugVisit[] }

export function debugPlan(output: AiPlannerOutput): DebugPlan {
  return { dates: output.days.map((day) => day.date), visits: output.days.flatMap((day) => day.visits.map((visit, position) => ({
    date: day.date, position, placeName: visit.placeName, savedPlaceId: visit.savedPlaceId,
    startTime: visit.startTime, durationMinutes: visit.durationMinutes, mealType: visit.mealType, description: visit.description, kind: 'visit' as const,
  }))) };
}

export function summarizePlan(plan: DebugPlan, expectedDates: string[]) {
  return {
    missingDates: expectedDates.filter((date) => !plan.dates.includes(date)),
    unexpectedDates: [...new Set(plan.dates.filter((date) => !expectedDates.includes(date)))],
    duplicateDates: [...new Set(plan.dates.filter((date, index) => plan.dates.indexOf(date) !== index))],
    days: [...new Set([...expectedDates, ...plan.dates])].map((date) => {
      const visits = plan.visits.filter((visit) => visit.date === date && visit.kind === 'visit');
      const mealsKnown = visits.every((visit) => visit.mealType !== undefined);
      return {
        date, visitCount: visits.length,
        sightseeingCount: mealsKnown ? visits.filter((visit) => visit.mealType === null).length : null,
        breakfast: mealsKnown ? visits.filter((visit) => visit.mealType === 'breakfast').length : null,
        lunch: mealsKnown ? visits.filter((visit) => visit.mealType === 'lunch').length : null,
        dinner: mealsKnown ? visits.filter((visit) => visit.mealType === 'dinner').length : null,
        mealTypeStatus: mealsKnown ? 'available' : 'not_stored',
        correlatedMealCounts: visits.every((visit) => visit.sourceMealType !== undefined) ? {
          provenance: 'selected_model_output_not_persisted_mealType',
          sightseeing: visits.filter((visit) => visit.sourceMealType === null).length,
          breakfast: visits.filter((visit) => visit.sourceMealType === 'breakfast').length,
          lunch: visits.filter((visit) => visit.sourceMealType === 'lunch').length,
          dinner: visits.filter((visit) => visit.sourceMealType === 'dinner').length,
        } : null,
        automaticItems: plan.visits.filter((visit) => visit.date === date && visit.kind !== 'visit'),
      };
    }),
  };
}

function keyedVisits(plan: DebugPlan) {
  const occurrences = new Map<string, number>();
  return new Map(plan.visits.filter((visit) => visit.kind === 'visit').map((visit) => {
    const name = (visit.sourceName ?? visit.placeName).normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
    const base = `${visit.date}:${name}`;
    const occurrence = occurrences.get(base) ?? 0;
    occurrences.set(base, occurrence + 1);
    return [`${base}:${occurrence}`, visit];
  }));
}

/** Occurrence-aware name alignment, not a heuristic quality score or an assertion of semantic equivalence. */
export function comparePlans(before: DebugPlan, after: DebugPlan, expectedDates: string[]) {
  const left = keyedVisits(before);
  const right = keyedVisits(after);
  const fields = ['placeName', 'savedPlaceId', 'startTime', 'durationMinutes', 'mealType', 'position', 'description'] as const;
  return {
    before: summarizePlan(before, expectedDates), after: summarizePlan(after, expectedDates),
    added: [...right].filter(([key]) => !left.has(key)).map(([, visit]) => visit),
    removed: [...left].filter(([key]) => !right.has(key)).map(([, visit]) => visit),
    changed: [...left].flatMap(([key, previous]) => {
      const next = right.get(key);
      if (!next) return [];
      const changes = fields.filter((field) => previous[field] !== next[field]).map((field) => ({
        field, before: previous[field] ?? null, after: next[field] ?? null,
        availability: field === 'mealType' && next.mealType === undefined ? 'not_stored' : 'available',
      }));
      return changes.length ? [{ key, changes, before: previous, after: next }] : [];
    }),
    interpretation: 'Visit count changes are observations, not a quality verdict. Name changes without matching provenance appear as added/removed.',
  };
}

export function observeTimeGaps(plan: DebugPlan) {
  const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
  return [...new Set(plan.dates)].flatMap((date) => {
    const visits = plan.visits.filter((visit) => visit.date === date).sort((a, b) => a.position - b.position);
    return visits.slice(1).map((destination, index) => {
      const origin = visits[index]!;
      const gapMinutes = origin.startTime && origin.durationMinutes !== null && origin.durationMinutes !== undefined && destination.startTime
        ? minutes(destination.startTime) - minutes(origin.startTime) - origin.durationMinutes : null;
      return { date, origin, destination, gapMinutes, routeStatus: 'not_called_in_generation', travelMode: null, routeDurationMinutes: null, insufficientTravelTime: null };
    });
  });
}
