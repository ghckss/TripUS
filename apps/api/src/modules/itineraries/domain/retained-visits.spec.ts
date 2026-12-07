import { describe, expect, it } from 'vitest';
import { retainedVisits } from './retained-visits';
import { ItinerarySource, VisitStatus, type ItineraryItemEntity } from './entities/itinerary-item.entity';

const visit = (id: string, date = '2027-01-01', scheduledTime = '10:00') => ({
  id, savedPlaceId: 'park', date, position: 0, scheduledTime, durationMinutes: 60,
  activitySummary: 'walk', source: ItinerarySource.Manual, visitStatus: VisitStatus.Rated, rating: 5, review: '좋았어요',
} as ItineraryItemEntity);

describe('visit identity retention', () => {
  it('retains ID and records through time, duration, order and summary edits', () => {
    const old = visit('old');
    expect(retainedVisits([old], [{ ...old, scheduledTime: '12:00', durationMinutes: 90, position: 2, activitySummary: 'updated' }])).toEqual([old]);
  });
  it('retains an unambiguous occurrence moved to a different date', () => {
    const old = visit('old');expect(retainedVisits([old], [{ ...old, date: '2027-01-02' }])).toEqual([old]);
  });
  it('keeps different-date repeat records separate when reordering the request', () => {
    const a = visit('a'), b = visit('b', '2027-01-02');
    expect(retainedVisits([a, b], [b, a])).toEqual([b, a]);
  });
  it('distinguishes same-day repeats by unchanged schedule rather than array order', () => {
    const a = visit('a'), b = visit('b', a.date!, '14:00');
    expect(retainedVisits([a, b], [{ ...b, position: 0 }, { ...a, position: 1 }])).toEqual([b, a]);
  });
  it('refuses ambiguous same-day repeats instead of resetting or swapping their records', () => {
    const a = visit('a'), b = visit('b', a.date!, '14:00');
    expect(retainedVisits([a, b], [{ ...a, scheduledTime: '11:00' }, { ...b, scheduledTime: '15:00' }])).toBeNull();
  });
  it('does not duplicate records onto a newly added repeat', () => {
    const a = visit('a');expect(retainedVisits([a], [a, { ...a, date: '2027-01-02' }])).toEqual([a, undefined]);
  });
  it('never transfers records to a different saved place', () => {
    const a = visit('a');expect(retainedVisits([a], [{ ...a, savedPlaceId: 'restaurant' }])).toEqual([undefined]);
  });
  it('does not interpret an ambiguous repeat removal plus addition as a date move', () => {
    const a = visit('a'), b = visit('b', '2027-01-02');
    expect(retainedVisits([a, b], [a, { ...b, date: '2027-01-03' }])).toBeNull();
  });
});
