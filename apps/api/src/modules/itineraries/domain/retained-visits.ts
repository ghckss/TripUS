import type { ItineraryItemEntity } from './entities/itinerary-item.entity';

type Placement = Pick<ItineraryItemEntity, 'savedPlaceId' | 'date' | 'position'> & Partial<Pick<ItineraryItemEntity, 'scheduledTime' | 'durationMinutes' | 'activitySummary'>>;

/** Resolve only unambiguous occurrences. Never move a record to an arbitrary repeat. */
export function retainedVisits(previous: ItineraryItemEntity[], input: Placement[]): Array<ItineraryItemEntity | undefined> | null {
  const result = input.map((): ItineraryItemEntity | undefined => undefined);
  const used = new Set<string>();
  const match = (predicate: (old: ItineraryItemEntity, next: Placement) => boolean) => {
    for (const [index, next] of input.entries()) {
      if (result[index]) continue;
      const old = previous.filter((p) => !used.has(p.id) && p.savedPlaceId === next.savedPlaceId && predicate(p, next));
      if (old.length !== 1) continue;
      const prior = old[0]!;
      const competing = input.filter((v, i) => !result[i] && v.savedPlaceId === prior.savedPlaceId && predicate(prior, v));
      if (competing.length !== 1) continue;
      result[index] = prior;
      used.add(prior.id);
    }
  };
  match((p, n) => p.date === n.date);
  match((p, n) => p.date === n.date && p.scheduledTime?.slice(0, 5) === n.scheduledTime?.slice(0, 5)
    && (p.durationMinutes ?? null) === (n.durationMinutes ?? null) && (p.activitySummary ?? null) === (n.activitySummary ?? null));
  match((p) => previous.filter((v) => v.savedPlaceId === p.savedPlaceId).length === 1
    && input.filter((v) => v.savedPlaceId === p.savedPlaceId).length === 1);
  // Remaining same-place candidates are ambiguous; silently recreating them loses records/photos.
  if (input.some((n, i) => !result[i] && previous.some((p) => !used.has(p.id) && p.savedPlaceId === n.savedPlaceId))) return null;
  return result;
}
