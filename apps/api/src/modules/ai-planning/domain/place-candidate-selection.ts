import { placeNameEvidence } from './place-name-evidence';
import { effectivePlaceType, isTransportStop, placeCompatibility } from './place-compatibility';
import type { AiPlannerVisit } from './ai-planner.port';
import type { PlaceSearchCandidate } from '../../places/domain/place-search.port';

const normalize = (s: string) => s.normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const words = (s: string) => normalize(s).split(' ').filter((w) => w.length > 1);
export const isFoodFacility = (type: string) => /restaurant|noodle_shop|food_court|market|bakery|meal_takeaway|meal_delivery/.test(type);
export const isNonMealFacility = (type: string) => isTransportStop(type) || /park|museum|garden|hiking|waterfall|pier|beach|scenic|monument|bus_stop|transit|transportation|train_station|school|university/.test(type);

/** A provisional translation needs affirmative purpose evidence and no contradictory comparable name. */
export function candidateEligibility(visit: AiPlannerVisit, place: PlaceSearchCandidate, countries: readonly string[] = []) {
  const identity = placeNameEvidence(visit.placeName, place.name, place.address);
  const compatibility = placeCompatibility(visit, place, countries);
  const embeddedName = identity.comparisons.some((c) => c.distinctive.includes(identity.candidateName));
  // Shared Han characters are only auxiliary evidence for a provisional translation.
  const sharedHan = [...identity.requestName.matchAll(/(?=([\p{Script=Han}]{2}))/gu)].some((m) => identity.candidateName.includes(m[1]!));
  const reason = compatibility.status === 'incompatible' ? compatibility.reason : !identity.accepted ? identity.reason
    : identity.status === 'unknown' && Boolean(visit.mealType) && identity.sameScript && !embeddedName && !sharedHan ? 'unverified_comparable_name'
    : identity.status === 'unknown' && compatibility.status !== 'compatible' ? 'identity_and_purpose_unverified' : null;
  return { eligible: reason === null, reason: reason ?? (identity.status === 'unknown' ? 'provisional_purpose_supported_translation' : 'name_evidence_supported'), identity, compatibility,
    provisional: identity.status === 'unknown' };
}

/** Rank the candidates already returned by Text Search. A translation is not evidence of mismatch. */
export function selectPlaceCandidate(visit: AiPlannerVisit, candidates: PlaceSearchCandidate[], usedIds: ReadonlySet<string>, anchors: Array<{ latitude: number | null; longitude: number | null }> = [], countries: readonly string[] = []): PlaceSearchCandidate | null {
  const requested = words(visit.placeName);
  const regions = words(visit.regionName);
  const sightseeing = !visit.mealType;
  const street = /street|old town|老街|거리|라오지에/i.test(visit.placeName);
  const trail = /trail|hiking|트레일|등산로/i.test(visit.placeName);
  const ranked = candidates.flatMap((place) => {
    const type = effectivePlaceType(place);
    const eligibility = candidateEligibility(visit, place, countries);
    if (!eligibility.eligible) return [];
    if (/^(country|administrative_area_level_\d|locality|sublocality)$/.test(type)) return [];
    if (visit.mealType && isNonMealFacility(type)) return [];
    const explicitTransportVisit = /station|terminal|tunnel|역|정거장|터널|隧道/i.test(visit.placeName);
    if (sightseeing && (/corporate_office/.test(type) || (!explicitTransportVisit && /bus_stop|transit_station|train_station|transportation_service/.test(type)))) return [];
    if (/school|university/.test(type) && !/school|university|학교|대학교|캠퍼스|學校/i.test(visit.placeName)) return [];
    const name = normalize(place.name), address = normalize(place.address ?? '');
    const overlap = requested.filter((w) => name.includes(w)).length;
    const regionOverlap = regions.filter((w) => address.includes(w)).length;
    const identity = eligibility.identity;
    const distances = anchors.flatMap((a) => a.latitude !== null && a.longitude !== null && place.latitude !== null && place.longitude !== null
      ? [Math.hypot((a.latitude - place.latitude) * 111, (a.longitude - place.longitude) * 111 * Math.cos(a.latitude * Math.PI / 180))] : []);
    const distancePenalty = distances.length ? Math.min(...distances) / 50 : 0;
    if (street && /bus_stop|transportation/.test(type)) return [];
    if (trail && /tunnel|隧道|터널/i.test(place.name) && !/tunnel|隧道|터널/i.test(visit.placeName)) return [];
    const score = overlap * 4 + regionOverlap * 2 + (normalize(visit.placeName) === name ? 8 : 0)
      + (visit.mealType && isFoodFacility(type) ? 5 : 0) - (usedIds.has(place.googlePlaceId) ? 6 : 0) - distancePenalty;
    return [{ place, score, identityStrength: identity.strength }];
  }).sort((a, b) => b.identityStrength - a.identityStrength || b.score - a.score);
  return ranked[0]?.place ?? null;
}
