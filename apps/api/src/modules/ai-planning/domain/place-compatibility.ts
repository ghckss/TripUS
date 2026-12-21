import { countryConflict } from './place-geography';
import type { AiPlannerVisit } from './ai-planner.port';
import type { PlaceSearchCandidate } from '../../places/domain/place-search.port';

export interface PlaceCompatibility {
  status: 'compatible' | 'incompatible' | 'unknown';
  reason: string;
  evidence?: Record<string, unknown>;
}
const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
// Compare only explicit administrative units in the same writing system. Translations,
// parent cities and missing administrative evidence cannot establish a contradiction.
const districts = (s: string) => [...s.replace(/[’']/g, '').matchAll(/([a-z]+)\s+district\b|([\p{Script=Han}]+[區区])|([가-힣]+구)(?=\s|$)/giu)]
  .map((m) => normalize((m[1] ?? m[2] ?? m[3] ?? '').replace(/^.*[市縣县]/u, '')));

/** Stop/station facilities from the provider taxonomy; bridges and scenic piers are not stops. */
export const isTransportStop = (type: string) => /^(bus_station|bus_stop|light_rail_station|subway_station|train_station|tram_stop|transit_depot|transit_station|transit_stop|taxi_stand|transportation_service)$/.test(type);
export const requestsTransportExperience = (name: string) => /station|terminal|tunnel|gondola|cable\s*car|funicular|tram|railway|[가-힣]+역(?=\s|$|[()])|정거장|터널|케이블카|곤돌라|隧道|纜車|車站/i.test(name);

export const effectivePlaceType = (place: PlaceSearchCandidate) => place.primaryType ?? place.types?.find((t) => !['point_of_interest', 'establishment'].includes(t)) ?? '';
export function placeCompatibility(visit: AiPlannerVisit, place: PlaceSearchCandidate, countries: readonly string[] = []): PlaceCompatibility {
  const conflict = countryConflict(visit, place, countries);
  if (conflict) return { status: 'incompatible', reason: conflict.reason, evidence: conflict };
  const type = effectivePlaceType(place);
  const requested = districts(visit.regionName);
  const actual = districts(place.address ?? '');
  const script = (s: string) => /[a-z]/i.test(s) ? 'latin' : /[가-힣]/.test(s) ? 'hangul' : 'han';
  if (requested.length && actual.length && requested.some((r) => actual.some((a) => script(r) === script(a)))
    && !requested.some((r) => actual.includes(r))) return { status: 'incompatible', reason: 'explicit_district_conflict' };
  if (!visit.mealType && isTransportStop(type) && !requestsTransportExperience(visit.placeName)) return { status: 'incompatible', reason: 'transport_stop_for_tourism' };
  if (visit.mealType && isTransportStop(type)) return { status: 'incompatible', reason: 'meal_at_non_food_facility' };
  const purpose = `${visit.placeName} ${visit.description}`;
  const foodExperience = /cafe|coffee|dessert|bakery|tea\s*(house|experience|tasting)|brewery|restaurant|카페|커피|디저트|베이커리|찻집|다과|차\s*체험|양조장|식당|점심|저녁|餐廳|茶館/i.test(visit.placeName);
  const nature = /grassland|trail|hiking|waterfall|beach|forest|park|garden|scenic|mountain|thermal|valley|온천|공원|정원|초원|트레킹|등산|산책로|폭포|해변|숲|국립공원|草原|步道/i.test(purpose);
  const foodOnly = /restaurant|noodle_shop|cafe|coffee_shop|bakery|tea_house|snack_bar|bar|meal_takeaway|meal_delivery/.test(type);
  if (!visit.mealType && nature && !foodExperience && foodOnly)
    return { status: 'incompatible', reason: 'nature_visit_at_food_facility' };
  if (visit.mealType && /park|museum|garden|hiking|waterfall|pier|beach|scenic|monument|bus_stop|transit|school|university/.test(type))
    return { status: 'incompatible', reason: 'meal_at_non_food_facility' };
  if (!type || type === 'point_of_interest' || type === 'establishment') return { status: 'unknown', reason: 'insufficient_facility_evidence' };
  if ((foodExperience || visit.mealType) && (foodOnly || /^(food_court|market)$/.test(type))) return { status: 'compatible', reason: 'food_experience_facility' };
  if (nature && /park|hiking|beach|waterfall|forest|lake|river|nature_preserve|mountain_peak|scenic_spot/.test(type)) return { status: 'compatible', reason: 'nature_facility' };
  if (nature && type === 'tourist_attraction' && /park|waterfall|scenic|공원|폭포|풍경|지열곡|風景|瀑布|地熱谷/i.test(place.name)) return { status: 'compatible', reason: 'provider_named_nature_attraction' };
  if (/street|old town|老街|옛거리|라오지에|상점가/.test(purpose.toLowerCase()) && /^(market|tourist_attraction|historical_place|historical_landmark)$/.test(type)) return { status: 'compatible', reason: 'street_visit_facility' };
  if (/wharf|pier|부두|碼頭/i.test(purpose) && /^(fishing_pier|ferry_terminal|ferry_service|marina|observation_deck)$/.test(type)) return { status: 'compatible', reason: 'waterfront_visit_facility' };
  if (/temple|shrine|사찰|寺|廟/i.test(purpose) && /place_of_worship|temple|shrine/.test(type)) return { status: 'compatible', reason: 'religious_visit_facility' };
  if (/museum|박물관|博物/i.test(purpose) && /museum|tourist_attraction/.test(type)) return { status: 'compatible', reason: 'museum_visit_facility' };
  if (requestsTransportExperience(visit.placeName) && isTransportStop(type)) return { status: 'compatible', reason: 'explicit_transport_experience' };
  return { status: 'unknown', reason: 'purpose_not_confirmed' };
}
