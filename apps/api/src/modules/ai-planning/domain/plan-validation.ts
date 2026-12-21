import { placeNameEvidence } from './place-name-evidence';
import { requestedCountries } from './place-geography';
import { effectivePlaceType, placeCompatibility } from './place-compatibility';
import { candidateEligibility, isFoodFacility, isNonMealFacility } from './place-candidate-selection';
import { requestedDailyTimeWindow } from './requested-daily-time-window';
import type { AiPlannerInput, AiPlannerOutput, AiPlannerVisit } from './ai-planner.port';
import type { PlaceSearchCandidate } from '../../places/domain/place-search.port';

export interface PlanIssue {
  issue: string;
  severity: 'error' | 'review' | 'unknown';
  date?: string;
  visitIndex?: number;
  evidence?: Record<string, unknown>;
}
export interface ResolvedVisit {
  date: string;
  visitIndex: number;
  place: PlaceSearchCandidate | null;
  failure?: string;
  visitId?: string;
  identityAction?: string;
  identityEvidence?: ReturnType<typeof placeNameEvidence>;
  compatibilityEvidence?: ReturnType<typeof placeCompatibility>;
  provenance?: 'user_saved' | 'ai_search';
  previousGooglePlaceId?: string | null;
}
export interface PlanAssessment {
  execution?: { status: 'completed' | 'not_executed' | 'failed' | 'interrupted'; reason?: string };
  issues: PlanIssue[];
  resolvedVisits: ResolvedVisit[];
  routeLegs?: Array<{ date: string; visitIndex: number; durationMinutes: number | null; originGooglePlaceId?: string; destinationGooglePlaceId?: string }>;
}
export interface PlanValidationContext {
  signal: AbortSignal;
  deadlineMs: number;
  identities?: Array<{ date: string; visitIndex: number; sourceVisitId: string | null; action: 'preserve' | 'replace' | 'new' }>;
}
export type AssessPlan = (plan: AiPlannerOutput, context: PlanValidationContext) => Promise<PlanAssessment>;

const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const food = /식사|먹거리|음식|요리|점심|저녁|식당|餐|food|dining|lunch|dinner/i;
const cafe = /cafe|tea_house|coffee_shop/i;
const broad = new Set(['country', 'administrative_area_level_1', 'administrative_area_level_2', 'locality', 'sublocality']);

/** Opening periods are destination-local wall time; openNow is never used for a planned date. */
export function openingHoursIssue(date: string, startTime: string, duration: number, place: PlaceSearchCandidate): PlanIssue | null {
  const hours = place.regularOpeningHours;
  if (!hours || hours.periods.length === 0) return { issue: 'OPENING_HOURS_UNKNOWN', severity: 'unknown', evidence: { basis: 'regular', specialHours: 'not_available' } };
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  const start = weekday * 1440 + minutes(startTime), end = start + duration;
  const periods = hours.periods;
  const valid = (p: { day: number; hour: number; minute: number }) => Number.isInteger(p.day) && p.day >= 0 && p.day <= 6 && Number.isInteger(p.hour) && p.hour >= 0 && p.hour <= 23 && Number.isInteger(p.minute) && p.minute >= 0 && p.minute <= 59;
  if (periods.some((p) => !valid(p.open) || (p.close && !valid(p.close)))) return { issue: 'OPENING_HOURS_UNKNOWN', severity: 'unknown', evidence: { reason: 'invalid_period_data' } };
  if (periods.length === 1 && periods[0]?.open.day === 0 && periods[0].open.hour === 0 && periods[0].open.minute === 0 && !periods[0].close) return null;
  const intervals = periods.flatMap(({ open, close }) => {
    if (!close) return [];
    const a = open.day * 1440 + open.hour * 60 + open.minute;
    let b = close.day * 1440 + close.hour * 60 + close.minute;
    if (b <= a) b += 10080;
    return [-10080, 0, 10080].map((shift) => [a + shift, b + shift] as const);
  }).sort((a, b) => a[0] - b[0]);
  if (periods.some((p) => !p.close)) return { issue: 'OPENING_HOURS_UNKNOWN', severity: 'unknown' };
  // Merge adjoining intervals, but never bridge a break time.
  let covered = start;
  for (const [a, b] of intervals) if (a <= covered && b > covered) covered = b;
  return covered >= end ? null : { issue: 'OUTSIDE_OPENING_HOURS', severity: 'error', evidence: {
    startTime, durationMinutes: duration, periods, basis: 'regular', specialHours: 'not_available', timezoneBasis: 'destination_local',
  } };
}

/** A trailhead's visitor-centre office hours cannot establish the hours of an outdoor round trip. */
export function visitOpeningHoursIssue(date: string, visit: AiPlannerVisit, place: PlaceSearchCandidate): PlanIssue | null {
  const outdoorRoundTrip = !visit.mealType && /왕복\s*(?:등반|등산|산행)|(?:round[ -]trip|out[ -]and[ -]back)\s+(?:hike|trek)/i.test(visit.description);
  const indoorPurpose = /전시|상담|내부\s*관람|ticket\s*office|visitor\s*cent(?:er|re)\s*tour/i.test(visit.description);
  if (effectivePlaceType(place) === 'visitor_center' && outdoorRoundTrip && !indoorPurpose) return {
    issue: 'OPENING_HOURS_UNKNOWN', severity: 'unknown', evidence: {
      reason: 'facility_hours_do_not_cover_outdoor_activity', primaryType: 'visitor_center',
      facilityRegularHours: place.regularOpeningHours ?? null, activityHours: 'not_available', specialHours: 'not_available',
    },
  };
  return openingHoursIssue(date, visit.startTime, visit.durationMinutes, place);
}

export function validateResolvedPlan(plan: AiPlannerOutput, input: AiPlannerInput, resolved: ResolvedVisit[]): PlanIssue[] {
  const issues: PlanIssue[] = [];
  for (const day of plan.days) {
    const ids = new Map<string, number>();
    const actualMeals = new Set<string>();
    for (const [visitIndex, visit] of day.visits.entries()) {
      const match = resolved.find((r) => r.date === day.date && r.visitIndex === visitIndex);
      const place = match?.place;
      const add = (issue: PlanIssue) => issues.push({ ...issue, date: day.date, visitIndex });
      if (!place) { add({ issue: 'PLACE_MATCH_FAILED', severity: 'error', evidence: { reason: match?.failure ?? 'not_found', placeName: visit.placeName } }); continue; }
      const compatibility = placeCompatibility(visit, place, requestedCountries(input));
      if (compatibility.status === 'incompatible' && compatibility.reason !== 'meal_at_non_food_facility') add({ issue: 'PLACE_MATCH_MISMATCH', severity: 'error', evidence: { reason: compatibility.reason, requested: visit, place } });
      if (compatibility.status === 'unknown' || match?.compatibilityEvidence?.status === 'unknown') add({ issue: 'PLACE_COMPATIBILITY_UNKNOWN', severity: 'unknown', evidence: { reason: match?.compatibilityEvidence?.status === 'unknown' ? match.compatibilityEvidence.reason : compatibility.reason, requestedRegion: visit.regionName, address: place.address, primaryType: place.primaryType } });
      // Existing user IDs and explicitly preserved physical POIs are provenance, not new name lookups.
      if (!visit.savedPlaceId && match?.provenance !== 'user_saved' && (match?.identityAction !== 'preserve' || match.identityEvidence)) {
        const identity = match?.identityEvidence ?? placeNameEvidence(visit.placeName, place.name, place.address);
        if (match?.identityAction !== 'preserve' && !candidateEligibility(visit, place, requestedCountries(input)).eligible && identity.accepted && identity.status === 'unknown') add({ issue: 'PLACE_MATCH_UNVERIFIED', severity: 'error', evidence: { reason: candidateEligibility(visit, place, requestedCountries(input)).reason, identity, googlePlaceId: place.googlePlaceId } });
        if (!identity.accepted) add({ issue: 'PLACE_MATCH_MISMATCH', severity: 'error', evidence: { reason: 'name_identity_conflict', identity, place } });
        else if (identity.status === 'unknown') {
          add({ issue: 'PLACE_IDENTITY_UNKNOWN', severity: 'unknown', evidence: { identity, googlePlaceId: place.googlePlaceId, provenance: match?.provenance ?? 'ai_search' } });
          add({ issue: 'PLACE_IDENTITY_REQUIRES_REVIEW', severity: 'review', evidence: { identity, googlePlaceId: place.googlePlaceId, reason: 'provisional_search_match' } });
        }
      }
      const previous = ids.get(place.googlePlaceId);
      if (previous !== undefined) {
        // Explicit repeated saved references are user provenance, unlike collisions between new recommendations.
        const original = day.visits[previous]!;
        const intentional = (visit.savedPlaceId !== null && visit.savedPlaceId === original.savedPlaceId)
          || (visit.placeName === original.placeName && /재방문|다시 방문|return to|revisit/i.test(input.additionalRequests ?? ''));
        add({ issue: intentional ? 'REVISIT_REQUIRES_REVIEW' : 'DUPLICATE_RESOLVED_PLACE', severity: intentional ? 'review' : 'error', evidence: { googlePlaceId: place.googlePlaceId, previousVisitIndex: previous, previousName: original.placeName, placeName: visit.placeName } });
      }
      ids.set(place.googlePlaceId, visitIndex);
      const type = effectivePlaceType(place);
      if (broad.has(type)) add({ issue: 'PLACE_MATCH_MISMATCH', severity: 'error', evidence: { reason: 'administrative_area', place } });
      else if (type === 'national_park') add({ issue: 'VISIT_POINT_REQUIRES_REVIEW', severity: 'review', evidence: { place } });
      if (!visit.mealType && !/station|terminal|tunnel|역|정거장|터널|隧道/i.test(visit.placeName) && /bus_stop|transit_station|transportation_service/.test(type)) add({ issue: 'PLACE_MATCH_MISMATCH', severity: 'error', evidence: { reason: 'transport_poi_for_visit', primaryType: type } });
      if (/school|university|corporate_office/.test(type) && !/school|university|학교|대학교|캠퍼스|學校/i.test(visit.placeName)) {
        const explicitPurpose = Boolean(visit.mealType) || /park|garden|museum|waterfall|beach|tower|restaurant|공원|정원|박물관|폭포|해변|식당/i.test(visit.placeName);
        add({ issue: 'PLACE_MATCH_MISMATCH', severity: explicitPurpose ? 'error' : 'review', evidence: { reason: 'incompatible_facility_type', requested: visit.placeName, place } });
      }
      const hours = visitOpeningHoursIssue(day.date, visit, place);
      if (hours) add({ ...hours, evidence: { ...hours.evidence, actualGooglePlaceId: place.googlePlaceId, requestedPlaceName: visit.placeName, actualPlaceName: place.name, identityStatus: match?.identityEvidence?.status ?? (visit.savedPlaceId ? 'user_saved' : 'not_recorded') } });
      if (visit.mealType) {
        const describesFood = food.test(visit.description);
        if (isNonMealFacility(type)) add({ issue: 'MEAL_PURPOSE_MISMATCH', severity: 'error', evidence: { primaryType: type, description: visit.description, mealType: visit.mealType } });
        else {
          const certainMeal = !cafe.test(type) && isFoodFacility(type) && (!/market/.test(type) || describesFood);
          if (certainMeal) actualMeals.add(visit.mealType);
          if (!certainMeal || cafe.test(type)) add({ issue: 'MEAL_SUITABILITY_REQUIRES_REVIEW', severity: 'review', evidence: { primaryType: type, description: visit.description, mealType: visit.mealType } });
        }
      }
    }
    // Full interior dates have a known meal opportunity. Partial/boundary dates remain semantic review.
    const window = requestedDailyTimeWindow(input.additionalRequests);
    const interior = day.date > input.trip.startDate && day.date < input.trip.endDate;
    const lower = Math.max(window ? minutes(window.startTime) : 0, day.date === input.trip.startDate && input.trip.startPoint?.time ? minutes(input.trip.startPoint.time) : 0);
    const upper = Math.min(window ? minutes(window.endTime) : 1440, day.date === input.trip.endDate && input.trip.endPoint?.time ? minutes(input.trip.endPoint.time) : 1440);
    if (interior || window) {
      for (const [mealType, start, end] of [['lunch', 660, 840], ['dinner', 1020, 1260]] as const) {
        if (Math.min(upper, end) - Math.max(lower, start) >= 60 && !actualMeals.has(mealType)) issues.push({ issue: 'MISSING_MEAL', severity: 'error', date: day.date, evidence: { mealType, basis: window ? 'explicit_daily_window' : 'full_interior_day' } });
      }
    }
  }
  return issues;
}
