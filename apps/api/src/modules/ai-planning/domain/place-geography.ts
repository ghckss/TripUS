import type { AiPlannerInput, AiPlannerVisit } from './ai-planner.port';
import type { PlaceSearchCandidate } from '../../places/domain/place-search.port';
const normal = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
// ICU's region names provide locale equivalents, not a tourism-specific alias database.
const names = new Map<string, Set<string>>();
const codes = new Set<string>();
const displays = ['en', 'ko', 'zh-Hant', 'zh-Hans'].flatMap((locale) => (['long', 'short'] as const).map((style) => new Intl.DisplayNames([locale], { type: 'region', style, fallback: 'none' })));
for (let a = 65; a <= 90; a++) for (let b = 65; b <= 90; b++) {
  const code = new Intl.Locale(`und-${String.fromCharCode(a, b)}`).region!;
  const english = displays[0]!.of(code);
  if (!english || english === code || ['EU', 'EZ', 'UN', 'QO', 'XA', 'XB', 'ZZ'].includes(code)) continue;
  codes.add(code);
}
for (const code of codes) for (const display of displays) {
  const name = display.of(code);
  if (name) { const key = normal(name); const set = names.get(key) ?? new Set<string>(); set.add(code); names.set(key, set); }
}
export function countryCode(value: string | null | undefined): string | null {
  if (!value) return null;
  if (/^[A-Z]{2}$/.test(value) && codes.has(value)) return value;
  const matches = names.get(normal(value)); return matches?.size === 1 ? [...matches][0]! : null;
}
export function placeCountry(place: PlaceSearchCandidate): { code: string | null; basis: string } {
  const explicit = countryCode(place.countryCode);
  const component = place.addressComponents?.find((c) => c.types.includes('country'));
  const structured = explicit ?? countryCode(component?.shortText?.toUpperCase()) ?? countryCode(component?.longText);
  if (structured) return { code: structured, basis: 'provider_country_component' };
  // Only an explicit final country label is accepted; mixed-language administrative names are not translated by guesswork.
  const tail = normal((place.address ?? '').replace(/\s*\d{3,}(?:-\d+)?$/, ''));
  const matches = [...names].filter(([name]) => tail === name || tail.endsWith(` ${name}`));
  const longest = matches.sort((a, b) => b[0].length - a[0].length)[0]?.[1];
  return { code: longest?.size === 1 ? [...longest][0]! : null, basis: longest ? 'explicit_address_country_suffix' : 'not_available' };
}
export function requestedCountries(input: AiPlannerInput): string[] {
  const allowed = new Set([countryCode(input.trip.destination), ...(input.trip.regions ?? []).map((r) => countryCode(r.name))].filter((c): c is string => Boolean(c)));
  const text = normal(input.additionalRequests ?? '');
  for (const [name, countries] of names) {
    if (countries.size !== 1 || !text.includes(name)) continue;
    const offset = text.indexOf(name), vicinity = text.slice(Math.max(0, offset - 12), offset + name.length + 24);
    if (/방문|여행|다녀|가고|visit|trip to|travel to/.test(vicinity) && !/피하|제외|않|안 가|avoid|not visit|do not/.test(vicinity)) allowed.add([...countries][0]!);
  }
  return [...allowed];
}
export function countryConflict(visit: AiPlannerVisit, place: PlaceSearchCandidate, allowed: readonly string[]) {
  if (visit.savedPlaceId || !allowed.length) return null;
  const actual = placeCountry(place);
  return actual.code && !allowed.includes(actual.code) ? { reason: 'explicit_country_conflict', actual, allowedCountries: allowed } : null;
}
