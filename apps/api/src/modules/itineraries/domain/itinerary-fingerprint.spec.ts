import { describe, expect, it } from 'vitest';
import { itineraryFingerprint, plannerSourceFingerprint } from './itinerary-fingerprint';
const row = { id: 'one', savedPlaceId: 'park', date: '2027-01-03', position: 0, scheduledTime: '09:00', durationMinutes: 60, activitySummary: 'walk', locked: false, verification: { assessedAt: 'old' } };
describe('AI save precondition', () => {
  it('compares semantic rows despite recreated IDs, ordering or generated boundary entries', () => {
    expect(itineraryFingerprint([row])).toBe(itineraryFingerprint([{ ...row, id: 'recreated' }, { ...row, id: 'boundary', boundaryType: 'start_point' }]));
  });
  it.each([{ scheduledTime: '10:00' }, { durationMinutes: 30 }, { activitySummary: 'changed' }, { locked: true }, { review: 'review' }, { verification: { assessedAt: 'new' } }, { date: '2027-01-04' }])('detects overwritten user fields: %j', (change) => {
    expect(itineraryFingerprint([row])).not.toBe(itineraryFingerprint([{ ...row, ...change }]));
  });
  it('does not block independent date edits but catches moves into or out of the target date', () => {
    const other = { ...row, id: 'other', date: '2027-01-04' };
    const before = itineraryFingerprint([row, other], row.date);
    expect(itineraryFingerprint([row, { ...other, activitySummary: 'edited' }], row.date)).toBe(before);
    expect(itineraryFingerprint([row, { ...other, date: row.date }], row.date)).not.toBe(before);
    expect(itineraryFingerprint([{ ...row, date: other.date }, other], row.date)).not.toBe(before);
  });
  it('detects changed trip boundaries, lodging or input places while ignoring own generated places and job metadata', () => {
    const trip = { title: 'trip', endPoint: { name: 'airport', time: '17:00' } };
    const place = { id: 'hotel', name: 'hotel', isPrimaryLodging: true };
    const before = plannerSourceFingerprint(trip, [place], ['hotel'], true);
    expect(plannerSourceFingerprint({ ...trip, endPoint: { name: 'airport', time: '15:00' } }, [place], ['hotel'], true)).not.toBe(before);
    expect(plannerSourceFingerprint(trip, [{ ...place, name: 'new hotel' }], ['hotel'], true)).not.toBe(before);
    expect(plannerSourceFingerprint(trip, [place, { id: 'ai-new', note: 'AI 추천 · generated' }], ['hotel'], true)).toBe(before);
    expect(plannerSourceFingerprint(trip, [place, { id: 'new-user-place' }], ['hotel'], true)).not.toBe(before);
  });
});
