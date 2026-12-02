import type { AiPlannerInput, AiPlannerOutput, AiPlannerVisit } from '../domain/ai-planner.port';
import type { ItineraryResponseDto } from '../../itineraries/application/dto/itinerary.dto';
import { comparePlans, debugPlan, observeTimeGaps, type DebugPlan, type DebugVisit } from './planner-comparison';

export interface TraceRecord { stage: string; data?: unknown; omitted?: boolean }
interface Match {
  date: string; visitIndex: number; sourceVisit: AiPlannerVisit;
  outcome: string; selectedPlace?: { id: string; name: string };
}

export function buildPlannerReport(records: TraceRecord[]) {
  const find = <T>(stage: string) => records.find((record) => record.stage === stage)?.data as T | undefined;
  const input = find<{ plannerInput: AiPlannerInput }>('server.input')?.plannerInput;
  const generate = find<{ parsed: AiPlannerOutput | null }>('generate.response')?.parsed;
  const review = find<{ parsed: AiPlannerOutput | null }>('review.response')?.parsed ?? find<{ parsed: AiPlannerOutput | null }>('repair.response')?.parsed;
  const selected = find<AiPlannerOutput>('server.before_processing');
  const final = find<{ status: string; itinerary: ItineraryResponseDto }>('server.final');
  const dates = input?.days.map((day) => day.date) ?? generate?.days.map((day) => day.date) ?? [];
  const matches = records.filter((record) => record.stage === 'place.match').map((record) => record.data as Match);
  const lodgingIds = new Set(input?.trip.lodgings.map((lodging) => lodging.savedPlaceId));
  const occurrences = new Map<string, number>();
  const finalPlan: DebugPlan | null = final ? {
    dates: [...new Set(final.itinerary.items.flatMap((item) => item.date ? [item.date] : []))],
    visits: final.itinerary.items.flatMap((item): DebugVisit[] => {
      if (!item.date) return [];
      const key = `${item.date}:${item.savedPlaceId}`;
      const occurrence = occurrences.get(key) ?? 0;
      occurrences.set(key, occurrence + 1);
      const source = matches.filter((match) => match.date === item.date && match.selectedPlace?.id === item.savedPlaceId)[occurrence];
      return [{ date: item.date, position: item.position ?? -1, placeName: item.placeName, sourceName: source?.sourceVisit.placeName, sourceMealType: source?.sourceVisit.mealType, description: item.activitySummary,
        savedPlaceId: item.savedPlaceId, startTime: item.scheduledTime, durationMinutes: item.durationMinutes,
        kind: item.boundaryType ? 'boundary' : lodgingIds.has(item.savedPlaceId) ? 'lodging' : 'visit' }];
    }),
  } : null;
  return {
    completeness: { omittedEvents: records.filter((record) => record.omitted).map((record) => record.stage),
      generateAvailable: Boolean(generate), reviewAvailable: Boolean(review), finalAvailable: Boolean(final), finalStatus: final?.status ?? null },
    generateReview: generate && review ? comparePlans(debugPlan(generate), debugPlan(review), dates) : null,
    selectedFinal: selected && finalPlan ? comparePlans(debugPlan(selected), finalPlan, dates) : null,
    validation: records.filter((record) => record.stage.endsWith('.validation')),
    selection: find<unknown>('review.selection') ?? null,
    placeMatches: matches,
    gaps: finalPlan ? observeTimeGaps(finalPlan) : [],
    usage: 'Read existing ai.planner.call_usage events by generationId/responseId. No duplicate usage event is emitted into trace files.',
    timeCorrections: records.filter((record) => record.stage === 'server.time_correction'),
    identityChanges: records.filter((record) => record.stage === 'correction.identities'),
    assessmentComparisons: records.filter((record) => record.stage === 'correction.assessment_comparison'),
    routeValidation: records.filter((record) => record.stage === 'validation.route'),
    resolvedValidation: records.filter((record) => record.stage === 'resolved.validation'),
    limitations: ['Bounded time correction evidence is in timeCorrections; routeValidation contains actual provider estimates.', 'Final storage does not retain mealType; unknown counts remain null.',
      'Name alignment uses occurrences; renamed model visits without provenance appear as additions/removals.',
      'A reduced visit count does not establish reduced quality.'],
  };
}
