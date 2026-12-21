import { describe, expect, it } from 'vitest';
import { openingHoursIssue, validateResolvedPlan } from './plan-validation';
import type { AiPlannerInput, AiPlannerOutput, AiPlannerVisit } from './ai-planner.port';
import type { PlaceSearchCandidate } from '../../places/domain/place-search.port';
const date = '2026-11-05';
const visit: AiPlannerVisit = { savedPlaceId: null, placeName: 'Park', regionName: 'Taipei', startTime: '10:00', durationMinutes: 60, mealType: null, description: '산책과 풍경' };
const input: AiPlannerInput = { additionalRequests: null, trip: { title: 'Trip', destination: 'Taiwan', regions: [], timezone: 'Asia/Taipei', startDate: date, endDate: date, startPoint: null, endPoint: null, lodgings: [] }, places: [], days: [{ date, startLodging: null, endLodging: null }] };
const place: PlaceSearchCandidate = { googlePlaceId: 'park', name: 'Park', address: null, latitude: 25, longitude: 121, primaryType: 'park', regularOpeningHours: { periods: [{ open: { day: 4, hour: 9, minute: 0 }, close: { day: 4, hour: 17, minute: 0 } }], weekdayDescriptions: [] } };
const plan = (...visits: AiPlannerVisit[]): AiPlannerOutput => ({ days: [{ date, visits }] });
function check(visits: AiPlannerVisit[], candidate: PlaceSearchCandidate | null = place, brief = input) { return validateResolvedPlan(plan(...visits), brief, visits.map((_, visitIndex) => ({ date, visitIndex, place: candidate }))); }
describe('resolved visit validation', () => {
  it.each([['08:00',60],['16:30',60],['17:00',30]] as const)('detects an opening hours conflict at %s', (time, duration) => {
    expect(openingHoursIssue(date,time,duration,place)).toMatchObject({ issue: 'OUTSIDE_OPENING_HOURS', severity: 'error', evidence: { basis: 'regular', specialHours: 'not_available' } });
  });
  it('accepts exact boundaries and treats missing data as unknown', () => {
    expect(openingHoursIssue(date,'09:00',480,place)).toBeNull();
    expect(openingHoursIssue(date,'09:00',60,{ ...place, regularOpeningHours: null })).toMatchObject({ severity: 'unknown' });
    expect(openingHoursIssue('2026-11-06','10:00',60,place)).toMatchObject({ issue: 'OUTSIDE_OPENING_HOURS' });
  });
  it('does not bridge break time', () => {
    const split = { ...place, regularOpeningHours: { weekdayDescriptions: [], periods: [
      { open: { day: 4, hour: 9, minute: 0 }, close: { day: 4, hour: 12, minute: 0 } },
      { open: { day: 4, hour: 13, minute: 0 }, close: { day: 4, hour: 17, minute: 0 } },
    ] } };
    expect(openingHoursIssue(date,'11:30',120,split)?.issue).toBe('OUTSIDE_OPENING_HOURS');
  });
  it('supports overnight weekly rollover and 24 hour periods', () => {
    const overnight = { ...place, regularOpeningHours: { weekdayDescriptions: [], periods: [{ open: { day: 6, hour: 22, minute: 0 }, close: { day: 0, hour: 2, minute: 0 } }] } };
    expect(openingHoursIssue('2026-11-08','01:00',60,overnight)).toBeNull();
    expect(openingHoursIssue(date,'23:00',60,{ ...place, regularOpeningHours: { weekdayDescriptions: [], periods: [{ open: { day: 0, hour: 0, minute: 0 } }] } })).toBeNull();
  });
  it('reports different names resolving to the same ID without deleting visits', () => {
    const visits = [visit,{ ...visit, placeName: 'Scenic Overlook', startTime: '14:00' }];
    expect(check(visits)).toContainEqual(expect.objectContaining({ issue: 'DUPLICATE_RESOLVED_PLACE', severity: 'error', visitIndex: 1 }));
    expect(visits).toHaveLength(2);
  });
  it('keeps intentional revisits as a review topic', () => {
    expect(check([{ ...visit,savedPlaceId: 'a' },{ ...visit,savedPlaceId: 'a',startTime: '14:00' }])).toContainEqual(expect.objectContaining({ issue: 'REVISIT_REQUIRES_REVIEW', severity: 'review' }));
  });
  it('does not exclude parks, beaches, streets or markets wholesale', () => {
    for (const primaryType of ['park','beach','tourist_attraction','market']) expect(check([visit],{ ...place, primaryType }).filter((i) => i.severity==='error')).toEqual([]);
  });
  it('catches administrative matches and incompatible facility types', () => {
    for (const primaryType of ['country','locality','school']) expect(check([visit],{ ...place, primaryType })).toContainEqual(expect.objectContaining({ issue: 'PLACE_MATCH_MISMATCH' }));
  });
  it('reports lookup failure without discarding the original visit', () => expect(check([visit],null)).toContainEqual(expect.objectContaining({ issue: 'PLACE_MATCH_FAILED', severity: 'error' })));
  it('keeps an outdoor round-trip hike at a visitor-centre anchor unverified instead of applying office hours', () => {
    const hike={...visit,startTime:'06:30',durationMinutes:600,description:'성판악에서 백록담을 향해 왕복 등반합니다. 사전 탐방예약과 당일 통제를 확인하세요.'};
    const issues=check([hike],{...place,primaryType:'visitor_center'});
    expect(issues).toContainEqual(expect.objectContaining({issue:'OPENING_HOURS_UNKNOWN',severity:'unknown',evidence:expect.objectContaining({reason:'facility_hours_do_not_cover_outdoor_activity',activityHours:'not_available'}) as unknown}));
    expect(issues.some(i=>i.issue==='OUTSIDE_OPENING_HOURS')).toBe(false);
  });
  it('still checks the building hours for an indoor visit even when hiking is also mentioned', () => {
    const issues=check([{...visit,startTime:'08:00',description:'센터 전시 관람 후 왕복 등반 코스를 살펴봅니다.'}],{...place,primaryType:'visitor_center'});
    expect(issues).toContainEqual(expect.objectContaining({issue:'OUTSIDE_OPENING_HOURS',severity:'error'}));
  });
  it('does not exempt a hiking visit from the actual park opening periods', () => {
    expect(check([{...visit,startTime:'08:00',description:'왕복 등반합니다.'}])).toContainEqual(expect.objectContaining({issue:'OUTSIDE_OPENING_HOURS',severity:'error'}));
  });
  it('rejects a sunset-only dinner, allows market food, and reviews a teahouse meal', () => {
    expect(check([{ ...visit,mealType:'dinner' }],{ ...place,primaryType:'fishing_pier' })).toContainEqual(expect.objectContaining({ issue:'MEAL_PURPOSE_MISMATCH' }));
    expect(check([{ ...visit,mealType:'lunch',description:'시장에서 현지 음식을 맛봅니다' }],{ ...place,primaryType:'market' }).filter((i) => i.severity==='error')).toEqual([]);
    expect(check([{ ...visit,mealType:'dinner',description:'차와 다과' }],{ ...place,primaryType:'tea_house' })).toContainEqual(expect.objectContaining({ issue:'MEAL_SUITABILITY_REQUIRES_REVIEW',severity:'review' }));
  });
  it('requires meals on a full day but respects a short explicit activity window', () => {
    const full = { ...input, trip: { ...input.trip,startDate:'2026-11-04',endDate:'2026-11-06' } };
    expect(check([visit],place,full).filter((i) => i.issue==='MISSING_MEAL')).toHaveLength(2);
    expect(check([visit],place,{ ...full,additionalRequests:'매일 09~11시 사이에만 관광' }).filter((i) => i.issue==='MISSING_MEAL')).toHaveLength(0);
    expect(check([visit]).filter((i) => i.issue==='MISSING_MEAL')).toHaveLength(0);
  });
});

describe('meal purpose cannot be created by description', () => {
 it('counts a provider-confirmed noodle shop meal without accepting a park or cafe as a meal', () => {
  const full={...input,trip:{...input.trip,startDate:'2026-11-04',endDate:'2026-11-06'}};
  const issues=check([{...visit,mealType:'lunch',description:'점심 식사'}],{...place,primaryType:'noodle_shop'},full);
  expect(issues.some(i=>i.issue==='MEAL_SUITABILITY_REQUIRES_REVIEW')).toBe(false);
  expect(issues.filter(i=>i.issue==='MISSING_MEAL').map(i=>i.evidence)).toEqual([{mealType:'dinner',basis:'full_interior_day'}]);
 });
 it.each(['national_park','park','museum','transportation_service','bus_stop'])('rejects %s with food words and does not satisfy the full-day lunch', (primaryType) => {
  const full={...input,trip:{...input.trip,startDate:'2026-11-04',endDate:'2026-11-06'}};
  const issues=check([{...visit,mealType:'lunch',description:'점심 식사와 현지 음식'}],{...place,primaryType},full);
  expect(issues).toContainEqual(expect.objectContaining({issue:'MEAL_PURPOSE_MISMATCH'}));
  expect(issues).toContainEqual(expect.objectContaining({issue:'MISSING_MEAL',evidence:{mealType:'lunch',basis:'full_interior_day'}}));
 });
 it('keeps an unconfirmed teahouse meal or missing type as review and does not count it', () => {
  const full={...input,trip:{...input.trip,startDate:'2026-11-04',endDate:'2026-11-06'}};
  for(const primaryType of ['tea_house',null]) {
   const issues=check([{...visit,mealType:'dinner',description:'식사 가능 여부 미확인'}],{...place,primaryType},full);
   expect(issues).toContainEqual(expect.objectContaining({issue:'MEAL_SUITABILITY_REQUIRES_REVIEW'}));
   expect(issues).toContainEqual(expect.objectContaining({issue:'MISSING_MEAL',evidence:{mealType:'dinner',basis:'full_interior_day'}}));
   expect(issues.some(i=>i.issue==='MEAL_PURPOSE_MISMATCH')).toBe(false);
  }
 });
});
