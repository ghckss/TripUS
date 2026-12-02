import type { AiPlannerVisit } from './ai-planner.port';
import type { PlaceSearchCandidate } from '../../places/domain/place-search.port';

const normalize = (s: string) => s.normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const words = (s: string) => normalize(s).split(' ').filter((w) => w.length > 1);
export const isFoodFacility = (type: string) => /restaurant|food_court|market|bakery|meal_takeaway|meal_delivery/.test(type);
export const isNonMealFacility = (type: string) => /park|museum|garden|hiking|waterfall|pier|beach|scenic|monument|bus_stop|transit|transportation|train_station|school|university/.test(type);

/** Rank the candidates already returned by Text Search. A translation is not evidence of mismatch. */
export function selectPlaceCandidate(visit: AiPlannerVisit, candidates: PlaceSearchCandidate[], usedIds: ReadonlySet<string>, anchors: Array<{ latitude: number | null; longitude: number | null }> = []): PlaceSearchCandidate | null {
  const requested = words(visit.placeName);
  const regions = words(visit.regionName);
  const sightseeing = !visit.mealType;
  const street = /street|old town|老街|거리|라오지에/i.test(visit.placeName);
  const trail = /trail|hiking|트레일|등산로/i.test(visit.placeName);
  const ranked = candidates.flatMap((place) => {
    const type = place.primaryType ?? '';
    if (/^(country|administrative_area_level_\d|locality|sublocality)$/.test(type)) return [];
    if (visit.mealType && isNonMealFacility(type)) return [];
    const explicitTransportVisit = /station|terminal|tunnel|역|정거장|터널|隧道/i.test(visit.placeName);
    if (sightseeing && (/corporate_office/.test(type) || (!explicitTransportVisit && /bus_stop|transit_station|train_station|transportation_service/.test(type)))) return [];
    if (/school|university/.test(type) && !/school|university|학교|대학교|캠퍼스|學校/i.test(visit.placeName)) return [];
    const name = normalize(place.name), address = normalize(place.address ?? '');
    const overlap = requested.filter((w) => name.includes(w)).length;
    const regionOverlap = regions.filter((w) => address.includes(w)).length;
    // Positive name evidence ranks aliases and bilingual names; lack of Latin overlap alone never rejects CJK translations.
    const latin = (s: string) => (s.match(/[a-z]/gi)?.length ?? 0) > (s.match(/[\p{L}]/gu)?.length ?? 0) * 0.7;
    const sameScript = latin(visit.placeName) && latin(place.name);
    const distinctive = requested.filter((w) => !/^(park|street|old|garden|forest|historic|trail|beach|area|recreation|national|restaurant)$/.test(w));
    const identityCoverage = distinctive.length ? distinctive.filter((w) => name.includes(w)).length / distinctive.length : 0;
    if (sameScript && normalize(visit.placeName) !== name && (overlap === 0 || identityCoverage < 0.6) && !distinctive.every((w) => address.includes(w))) return [];
    const distances = anchors.flatMap((a) => a.latitude !== null && a.longitude !== null && place.latitude !== null && place.longitude !== null
      ? [Math.hypot((a.latitude - place.latitude) * 111, (a.longitude - place.longitude) * 111 * Math.cos(a.latitude * Math.PI / 180))] : []);
    const distancePenalty = distances.length ? Math.min(...distances) / 50 : 0;
    if (street && /bus_stop|transportation/.test(type)) return [];
    if (trail && /tunnel|隧道|터널/i.test(place.name) && !/tunnel|隧道|터널/i.test(visit.placeName)) return [];
    const score = overlap * 4 + regionOverlap * 2 + (normalize(visit.placeName) === name ? 8 : 0)
      + (visit.mealType && isFoodFacility(type) ? 5 : 0) - (usedIds.has(place.googlePlaceId) ? 6 : 0) - distancePenalty;
    return [{ place, score }];
  }).sort((a, b) => b.score - a.score);
  return ranked[0]?.place ?? null;
}
