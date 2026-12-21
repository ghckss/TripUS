import { placeNameEvidence } from '../domain/place-name-evidence';
import { placeCompatibility } from '../domain/place-compatibility';
import { requestedCountries } from '../domain/place-geography';
import { candidateEligibility, selectPlaceCandidate } from '../domain/place-candidate-selection';
import type { AiPlannerInput, AiPlannerOutput } from '../domain/ai-planner.port';
import type { PlanAssessment, PlanValidationContext, ResolvedVisit } from '../domain/plan-validation';
import { validateResolvedPlan } from '../domain/plan-validation';
import type { PlaceSearchCandidate, PlaceSearchPort } from '../../places/domain/place-search.port';
import type { RoutesPort, TransitRouteEstimate } from '../../routes/domain/routes.port';
import { requestedTravelMode, requestedWalkingLimitMinutes } from '../../routes/domain/route-preferences';
export { requestedTravelMode } from '../../routes/domain/route-preferences';
import { tracePlanner } from '../debug/planner-trace';

/** Per-generation cache: no user requests or travel plans survive into another request. */
export class PlanAssessor {
  private readonly searches = new Map<string, Promise<PlaceSearchCandidate[]>>();
  private readonly identities = new Map<string, { place: PlaceSearchCandidate | null; date: string; identityEvidence?: ResolvedVisit['identityEvidence']; compatibilityEvidence?: ResolvedVisit['compatibilityEvidence']; provenance?: ResolvedVisit['provenance'] }>();
  private nextIdentity = 0;
  private readonly routes = new Map<string, Promise<TransitRouteEstimate | null>>();
  private readonly details = new Map<string, Promise<PlaceSearchCandidate | null>>();
  constructor(private readonly input: AiPlannerInput, private readonly search: PlaceSearchPort,
    private readonly routing: RoutesPort | undefined, private readonly saved: ReadonlyMap<string, PlaceSearchCandidate> = new Map()) {}

  async assess(plan: AiPlannerOutput, context: PlanValidationContext): Promise<PlanAssessment> {
    const resolvedVisits: ResolvedVisit[] = [];
    const candidates = new Map<string, PlaceSearchCandidate[]>();
    const tasks = plan.days.flatMap((day) => day.visits.map((visit, visitIndex) => ({ day, visit, visitIndex })));
    let cursor = 0;
    await Promise.all(Array.from({ length: Math.min(4, tasks.length) }, async () => {
      while (cursor < tasks.length) {
        const { day, visit, visitIndex } = tasks[cursor++]!;
        context.signal.throwIfAborted();
        const identity = context.identities?.find((r) => r.date === day.date && r.visitIndex === visitIndex);
        if (identity?.action === 'preserve') {
          const previous = identity.sourceVisitId ? this.identities.get(identity.sourceVisitId) : undefined;
          resolvedVisits.push({ date: day.date, visitIndex, visitId: identity.sourceVisitId ?? undefined,
            place: previous?.place ?? null, identityEvidence: previous?.identityEvidence, compatibilityEvidence: previous?.compatibilityEvidence, provenance: previous?.provenance,
            identityAction: 'preserve', previousGooglePlaceId: previous?.place?.googlePlaceId ?? null,
            ...(!previous ? { failure: 'unknown_visit_identity' } : {}) });
          continue;
        }
        const existing = visit.savedPlaceId ? this.input.places.find((p) => p.id === visit.savedPlaceId) : undefined;
        const key = JSON.stringify([existing?.id ?? null, visit.placeName, visit.regionName]);
        let promise = this.searches.get(key);
        if (!promise) {
          promise = (async () => {
            if (existing) {
              const stored = this.saved.get(existing.id);
              if (stored?.googlePlaceId && this.search.getSchedulingDetails) {
                let details = this.details.get(stored.googlePlaceId);
                if (!details) {
                  details = this.search.getSchedulingDetails(stored.googlePlaceId, { signal: context.signal }).then((d) => ({ ...stored, ...d, name: existing.name })).catch(() => { context.signal.throwIfAborted(); return { ...stored, name: existing.name }; });
                  this.details.set(stored.googlePlaceId, details);
                }
                const detail = await details; return detail ? [detail] : [];
              }
              return stored ? [{ ...stored, name: existing.name }] : [];
            }
            tracePlanner('validation.place_search', { date: day.date, visitIndex, query: visit.placeName, destination: `${visit.regionName}, ${this.input.trip.destination}` });
            return this.search.search(visit.placeName, `${visit.regionName}, ${this.input.trip.destination}`, undefined, { signal: context.signal });
          })().catch((error: unknown) => { context.signal.throwIfAborted(); tracePlanner('validation.place_failure', { date: day.date, visitIndex, errorName: error instanceof Error ? error.name : 'UnknownError' }); return []; });
          this.searches.set(key, promise);
        }
        candidates.set(`${day.date}:${visitIndex}`, await promise);
      }
    }));
    for (const day of plan.days) {
      const used = new Set(resolvedVisits.filter((r) => r.date === day.date && r.place).map((r) => r.place!.googlePlaceId));
      for (const [visitIndex, visit] of day.visits.entries()) {
        if (resolvedVisits.some((r) => r.date === day.date && r.visitIndex === visitIndex)) continue;
        const identity = context.identities?.find((r) => r.date === day.date && r.visitIndex === visitIndex);
        const options = candidates.get(`${day.date}:${visitIndex}`) ?? [];
        // A saved reference already identifies the physical POI; model spelling is not a new identity lookup.
        const place = visit.savedPlaceId && this.saved.has(visit.savedPlaceId) ? options[0] ?? null
          : selectPlaceCandidate(visit, options, used, this.input.trip.regions, requestedCountries(this.input));
        tracePlanner('validation.place_candidates', { date: day.date, visitIndex, requested: visit, candidates: candidates.get(`${day.date}:${visitIndex}`) ?? [], selected: place, compatibility: options.map((p) => ({ googlePlaceId: p.googlePlaceId, ...placeCompatibility(visit, p, requestedCountries(this.input)), selectionEvidence: candidateEligibility(visit, p, requestedCountries(this.input)), identityEvidence: placeNameEvidence(visit.placeName, p.name, p.address), selected: p === place })) });
        const visitId = identity?.sourceVisitId ?? `visit-${++this.nextIdentity}`;
        const previousGooglePlaceId = this.identities.get(visitId)?.place?.googlePlaceId ?? null;
        const provenance = visit.savedPlaceId ? 'user_saved' as const : 'ai_search' as const;
        const identityEvidence = place && provenance === 'ai_search' ? placeNameEvidence(visit.placeName, place.name, place.address) : undefined;
        const compatibilityEvidence = place ? placeCompatibility(visit, place, requestedCountries(this.input)) : undefined;
        this.identities.set(visitId, { place, date: day.date, identityEvidence, compatibilityEvidence, provenance });
        if (place) used.add(place.googlePlaceId);
        resolvedVisits.push({ date: day.date, visitIndex, place, visitId, previousGooglePlaceId, identityEvidence, compatibilityEvidence, provenance,
          identityAction: identity?.action ?? 'initial', ...(!place ? { failure: 'no_suitable_candidate' } : {}) });
      }
    }
    resolvedVisits.sort((a, b) => a.date.localeCompare(b.date) || a.visitIndex - b.visitIndex);
    const issues = validateResolvedPlan(plan, this.input, resolvedVisits);
    // Reuse provider evidence so Repair can use a real name instead of guessing another alias.
    // Candidates remain rejected until a corrected visit passes normal matching and validation.
    for (const issue of issues) if (issue.issue === 'PLACE_MATCH_FAILED' && issue.date && issue.visitIndex !== undefined) {
      const visit = plan.days.find((day) => day.date === issue.date)!.visits[issue.visitIndex]!;
      issue.evidence = { ...issue.evidence, searchCandidates: (candidates.get(`${issue.date}:${issue.visitIndex}`) ?? []).slice(0, 3).map((place) => {
        const eligibility = candidateEligibility(visit, place, requestedCountries(this.input));
        return { name: place.name, googlePlaceId: place.googlePlaceId, address: place.address, primaryType: place.primaryType,
          eligible: eligibility.eligible, eligibilityReason: eligibility.reason };
      }) };
    }
    for (const r of resolvedVisits) if (r.identityAction === 'replace' && r.place?.googlePlaceId && r.previousGooglePlaceId === r.place.googlePlaceId) issues.push({ issue: 'PLACE_REPLACEMENT_UNCHANGED', severity: 'error', date: r.date, visitIndex: r.visitIndex, evidence: { googlePlaceId: r.place.googlePlaceId } });
    const mode = requestedTravelMode(this.input.additionalRequests);
    if (mode === undefined && /도보|렌터카|렌트카|자가용|walking|rental car/i.test(this.input.additionalRequests ?? '')) issues.push({ issue: 'TRAVEL_MODE_REQUIRES_REVIEW', severity: 'review', evidence: { reason: 'scoped_or_ambiguous_preference', defaultMode: 'optimal' } });
    const routeLegs: NonNullable<PlanAssessment['routeLegs']> = [];
    for (const day of plan.days) {
      const visits = day.visits.map((visit, visitIndex) => ({ visit, visitIndex, place: resolvedVisits.find((r) => r.date === day.date && r.visitIndex === visitIndex)?.place }))
        .sort((a, b) => a.visit.startTime.localeCompare(b.visit.startTime));
      const nodes = [...(day.date === this.input.trip.startDate && this.input.trip.startPoint?.time ? [{ visit: { startTime: this.input.trip.startPoint.time, durationMinutes: 0 }, visitIndex: -1, place: this.boundary(this.input.trip.startPoint) }] : []),
        ...visits,
        ...(day.date === this.input.trip.endDate && this.input.trip.endPoint?.time ? [{ visit: { startTime: this.input.trip.endPoint.time, durationMinutes: 0 }, visitIndex: day.visits.length, place: this.boundary(this.input.trip.endPoint) }] : [])];
      // Lodgings have no wall time; estimate connection only when a comparable boundary exists.
      for (let i = 1; i < nodes.length; i++) {
        context.signal.throwIfAborted();
        const previous = nodes[i - 1]!, next = nodes[i]!;
        const endMinutes = timeMinutes(previous.visit.startTime) + previous.visit.durationMinutes;
        const gapMinutes = timeMinutes(next.visit.startTime) - endMinutes;
        const departureTime = localDeparture(day.date, endMinutes, this.input.trip.timezone);
        const origin = previous.place, destination = next.place;
        const base = { date: day.date, visitIndex: next.visitIndex, evidence: { origin, destination, gapMinutes, departureTime, requestedMode: mode,
          originIdentityStatus: resolvedVisits.find((r) => r.date === day.date && r.visitIndex === previous.visitIndex)?.identityEvidence?.status ?? (previous.visitIndex < 0 ? 'user_boundary' : 'not_available'),
          destinationIdentityStatus: resolvedVisits.find((r) => r.date === day.date && r.visitIndex === next.visitIndex)?.identityEvidence?.status ?? (next.visitIndex === day.visits.length ? 'user_boundary' : 'not_available') } };
        if (!this.routing || !origin?.googlePlaceId || !destination?.googlePlaceId || !departureTime) {
          routeLegs.push({ date: day.date, visitIndex: next.visitIndex, durationMinutes: null, originGooglePlaceId: origin?.googlePlaceId, destinationGooglePlaceId: destination?.googlePlaceId });
          issues.push({ ...base, issue: 'ROUTE_UNKNOWN', severity: 'unknown' }); continue;
        }
        const routeInput = { originGooglePlaceId: origin.googlePlaceId, destinationGooglePlaceId: destination.googlePlaceId,
          departureTime, travelMode: mode, fallbackTravelModes: [], maxFallbackWalkingMinutes: requestedWalkingLimitMinutes(this.input.additionalRequests), signal: context.signal };
        const key = JSON.stringify([origin.googlePlaceId, destination.googlePlaceId, mode, departureTime]);
        let promise = this.routes.get(key);
        if (!promise) {
          promise = origin.googlePlaceId === destination.googlePlaceId
            ? Promise.resolve({ durationMinutes: 0, distanceMeters: 0, travelMode: mode ?? 'walking', isFallback: false })
            : this.routing.transit(routeInput).catch(() => { context.signal.throwIfAborted(); return null; });
          this.routes.set(key, promise);
        }
        const route = await promise;
        routeLegs.push({ date: day.date, visitIndex: next.visitIndex, durationMinutes: route?.durationMinutes ?? null, originGooglePlaceId: origin.googlePlaceId, destinationGooglePlaceId: destination.googlePlaceId });
        tracePlanner('validation.route', { ...base.evidence, date: day.date, visitIndex: next.visitIndex, route,
          insufficientMinutes: route ? Math.max(0, route.durationMinutes - gapMinutes) : null });
        if (!route || !Number.isFinite(route.durationMinutes) || route.durationMinutes < 0) issues.push({ ...base, issue: 'ROUTE_UNKNOWN', severity: 'unknown' });
        else if (gapMinutes < route.durationMinutes) issues.push({ ...base, issue: 'INSUFFICIENT_TRAVEL_TIME', severity: 'error', evidence: { ...base.evidence, route, insufficientMinutes: route.durationMinutes - gapMinutes } });
      }
    }
    const result: PlanAssessment = { issues, resolvedVisits, routeLegs, execution: { status: 'completed' } };
    tracePlanner('resolved.validation', result);
    return result;
  }

  private boundary(point: AiPlannerInput['trip']['startPoint']): PlaceSearchCandidate | null {
    // Existing boundary inputs carry Google IDs at runtime; preserve their meaning without inferring countries or flights.
    const googlePlaceId = (point as (typeof point & { googlePlaceId?: string }))?.googlePlaceId;
    return point && googlePlaceId ? { ...point, googlePlaceId, primaryType: null } : null;
  }
}
const timeMinutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
export function localDeparture(date: string, minute: number, timezone: string): string | null {
  try {
    const wall = Date.parse(`${date}T00:00:00Z`) + minute * 60_000;
    let instant = wall;
    const formatter = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    for (let i = 0; i < 3; i++) {
      const parts = Object.fromEntries(formatter.formatToParts(new Date(instant)).map((p) => [p.type, p.value]));
      const local = Date.parse(`${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:00Z`);
      const delta = wall - local;
      if (delta === 0) return new Date(instant).toISOString();
      instant += delta;
    }
  } catch { /* Unknown/invalid timezone is not a route estimate. */ }
  return null;
}
