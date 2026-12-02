import { createHash } from 'node:crypto';

interface FingerprintItem {
  id: string;
  savedPlaceId: string;
  date: string | null;
  position: number | null;
  scheduledTime?: string | null;
  durationMinutes?: number | null;
  activitySummary?: string | null;
  travelMethod?: string | null;
  travelDurationMinutes?: number | null;
  locked?: boolean;
  source?: string;
  visitStatus?: string | null;
  rating?: number | null;
  review?: string | null;
  boundaryType?: unknown;
  verification?: unknown;
}

/** Compare persisted visits only; derived boundary rows and display fields are excluded. */
export function itineraryFingerprint(items: readonly FingerprintItem[], date?: string): string {
  const ordered = items.filter((item) => !item.boundaryType && (!date || item.date === date))
    .sort((a, b) => String(a.date).localeCompare(String(b.date)) || (a.position ?? 0) - (b.position ?? 0));
  const positions = new Map<string | null, number>();
  const rows = ordered.map((item) => {
      const position = item.date === null ? null : positions.get(item.date) ?? 0;
      if (position !== null) positions.set(item.date, position + 1);
      return [item.savedPlaceId, item.date, position, item.scheduledTime ?? null,
      item.durationMinutes ?? null, item.activitySummary ?? null, item.travelMethod ?? null,
      item.travelDurationMinutes ?? null, item.locked ?? false,
      item.visitStatus ?? null, item.rating ?? null, item.review ?? null, item.verification ?? null]; })
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return createHash('sha256').update(JSON.stringify(rows)).digest('hex');
}

interface SourceTrip {
  title?: unknown; destination?: unknown; regions?: unknown; timezone?: unknown;
  startDate?: unknown; endDate?: unknown; startPoint?: unknown; endPoint?: unknown;
  active?: unknown; archivedAt?: unknown;
  itineraryActivities?: readonly { date: string }[] | null;
}
interface SourcePlace {
  id: string; name?: unknown; googlePlaceId?: unknown; address?: unknown; latitude?: unknown;
  longitude?: unknown; tag?: unknown; preference?: unknown; note?: string | null; isPrimaryLodging?: unknown;
}
export interface GenerationPrecondition {
  itinerary: string;
  sources: string;
  placeIds: string[];
  includeNewUserPlaces: boolean;
}
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => item && typeof item === 'object' && !Array.isArray(item) && !(item instanceof Date)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);
}
export function plannerSourceFingerprint(trip: SourceTrip, places: readonly SourcePlace[], placeIds: readonly string[], includeNewUserPlaces: boolean, date?: string): string {
  const { title, destination, regions, timezone, startDate, endDate, startPoint, endPoint, active, archivedAt } = trip;
  const selected = places.filter((p) => placeIds.includes(p.id) || includeNewUserPlaces && !p.note?.startsWith('AI 추천 ·'))
    .map((p): [string, ...unknown[]] => [p.id, p.name ?? null, p.googlePlaceId ?? null, p.address ?? null, p.latitude ?? null, p.longitude ?? null,
      p.tag ?? null, p.preference ?? null, p.note?.startsWith('AI 추천 ·') ? null : p.note ?? null, p.isPrimaryLodging ?? false])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  return createHash('sha256').update(canonical({ title, destination, regions: regions ?? [], timezone, startDate, endDate,
    startPoint: startPoint ?? null, endPoint: endPoint ?? null, active, archivedAt: archivedAt ?? null,
    activities: (trip.itineraryActivities ?? []).filter((a) => !date || a.date === date), places: selected })).digest('hex');
}
