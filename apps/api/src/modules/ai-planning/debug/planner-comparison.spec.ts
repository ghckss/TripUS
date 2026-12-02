import { describe, expect, it } from 'vitest';
import { comparePlans, observeTimeGaps, summarizePlan, type DebugPlan, type DebugVisit } from './planner-comparison';

const visit: DebugVisit = { date: '2026-11-03', position: 0, placeName: 'Market', startTime: '12:00', durationMinutes: 60, mealType: 'lunch', kind: 'visit' };
const plan: DebugPlan = { dates: [visit.date], visits: [visit] };
describe('observational itinerary comparisons', () => {
  it('keeps duplicate place occurrences separate and detects time, duration, meal and match changes', () => {
    const before = { ...plan, visits: [visit, { ...visit, position: 1, startTime: '18:00', mealType: 'dinner' as const }] };
    const after = { ...before, visits: [visit, { ...visit, position: 1, sourceName: 'Market', placeName: 'Matched Market', startTime: '19:00', durationMinutes: 90, mealType: null }] };
    const result = comparePlans(before, after, plan.dates);
    expect(result.added).toEqual([]);
    expect(result.removed).toEqual([]);
    expect(result.changed).toHaveLength(1);
    expect(result.changed[0]?.changes.map((change) => change.field)).toEqual(['placeName', 'startTime', 'durationMinutes', 'mealType']);
  });
  it('reports date gaps and duplicate dates without treating fewer visits as a quality verdict', () => {
    const result = comparePlans({ dates: [visit.date, visit.date], visits: [visit] }, { dates: [], visits: [] }, [visit.date, '2026-11-04']);
    expect(result.before.duplicateDates).toEqual([visit.date]);
    expect(result.after.missingDates).toEqual([visit.date, '2026-11-04']);
    expect(result.removed).toHaveLength(1);
    expect(result).not.toHaveProperty('qualityScore');
  });
  it('does not invent meal classifications for persisted visits or count boundaries as tourism', () => {
    const stored = { ...plan, visits: [{ ...visit, mealType: undefined }, { ...visit, kind: 'lodging' as const }] };
    expect(summarizePlan(stored, plan.dates).days[0]).toMatchObject({ visitCount: 1, lunch: null, sightseeingCount: null, mealTypeStatus: 'not_stored' });
  });
  it('reports actual gaps without inventing route calls or movement insufficiency', () => {
    const gap = observeTimeGaps({ ...plan, visits: [visit, { ...visit, position: 1, startTime: '13:10' }] });
    expect(gap[0]).toMatchObject({ gapMinutes: 10, routeDurationMinutes: null, insufficientTravelTime: null, routeStatus: 'not_called_in_generation' });
  });
});
