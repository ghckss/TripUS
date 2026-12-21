import type { RouteTravelMode } from './routes.port';

/** Undefined selects the fastest provider route across modes; explicit whole-trip constraints take priority. */
export function requestedTravelMode(request: string | null | undefined): RouteTravelMode | undefined {
  const text = request ?? '';
  if (/(?:첫날|마지막 날|둘째|셋째|하루만|하루는|\d+일차|\d{1,2}월\s*\d{1,2}일|on (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))/i.test(text)) return undefined;
  if (/(?:렌터카|렌트카|자가용)[^\n]{0,10}(?:안|않|피하|없이)|no (?:car|rental)|대중교통|public transit|public transport/i.test(text)) return 'public_transit';
  const walking = /(?:도보로만|도보 위주|walking only|walk everywhere)/i.test(text);
  const car = /(?:렌터카|렌트카|자가용|rental car|by car)/i.test(text);
  return walking !== car ? walking ? 'walking' : 'car' : undefined;
}

export function requestedWalkingLimitMinutes(additionalRequests?: string | null): number | undefined {
  if (!additionalRequests) return undefined;
  const walkingFirst = additionalRequests.match(/(?:도보|걷기|걸어서|walking)[^\d\n]{0,20}(\d{1,3})\s*분/i);
  const numberFirst = additionalRequests.match(/(\d{1,3})\s*분[^\n]{0,20}(?:도보|걷기|걸어서|walking)/i);
  const value = Number.parseInt((walkingFirst ?? numberFirst)?.[1] ?? '', 10);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}
