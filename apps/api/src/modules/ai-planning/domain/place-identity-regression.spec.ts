import { describe, expect, it } from 'vitest';
import { placeNameEvidence } from './place-name-evidence';
import { selectPlaceCandidate } from './place-candidate-selection';
import { validateResolvedPlan } from './plan-validation';
import type { AiPlannerInput, AiPlannerVisit } from './ai-planner.port';
import type { PlaceSearchCandidate } from '../../places/domain/place-search.port';
import fixture from './fixtures/taipei-v25-identity-regression.json';
const input = fixture.input as unknown as AiPlannerInput;
const row = (part: string) => fixture.candidatePools.find((p) => p.requested.placeName.includes(part))!;
const select = (part: string) => { const p = row(part); return selectPlaceCandidate(p.requested as AiPlannerVisit, p.candidates, new Set(), input.trip.regions); };
const visit = row('Maokong Tea House').requested as AiPlannerVisit;
const poi = (name: string, primaryType = 'tea_house'): PlaceSearchCandidate => ({ ...row('Maokong Tea House').candidates[0]!, name, primaryType });
describe('recorded identity regressions', () => {
  it('selects the exact Maokong venue ahead of other restaurants in the complete recorded pool', () => {
    expect(select('Maokong Tea House')?.googlePlaceId).toBe('ChIJA9P30zkBaDQR6BRIueOOjTA');
    expect(placeNameEvidence(visit.placeName, 'Mountain Tea House')).toMatchObject({ accepted: false, status: 'mismatch' });
  });
  it('does not force a Ruifang match from the full recorded pool', () => expect(select('Ruifang Night Market')).toBeNull());
  it('rejects generic-only matches even when no other candidate exists', () => {
    expect(selectPlaceCandidate(visit, [poi('Mountain Tea House', 'restaurant')], new Set())).toBeNull();
  });
  it.each([
    ['Ruifang Night Market', 'Ruifeng Night Market'],
    ['Alpha Museum', 'Other Museum'],
    ['Alpha Cafe', 'Alphabet Cafe'],
    ['Alpha Park', 'Alpha Museum'],
    ['Alpha Art Museum', 'Alpha History Museum'],
    ['Tea House Museum', 'Other Museum'],
  ])('keeps identifying modifiers and facility distinctions: %s / %s', (a, b) => {
    expect(placeNameEvidence(a, b).accepted).toBe(false);
  });
  it('ranks exact bilingual evidence before a partial food-facility bonus', () => {
    const requested = { ...visit, placeName: 'Blue Mountain Cafe' };
    expect(selectPlaceCandidate(requested, [poi('Blue Mountain Cafe', 'cafe'), poi('Blue Mountain Cafe Annex', 'restaurant')], new Set())?.name).toBe('Blue Mountain Cafe');
  });
  it('does not let exact names override explicit district or branch conflicts', () => {
    expect(selectPlaceCandidate({ ...visit, regionName: 'North District' }, [{ ...poi('Maokong Tea House'), address: null }], new Set())).not.toBeNull();
    expect(selectPlaceCandidate({ ...visit, regionName: 'North District' }, [{ ...poi('Maokong Tea House'), address: 'South District' }], new Set())).toBeNull();
    expect(placeNameEvidence('Alpha Cafe (East Branch)', 'Alpha Cafe West Branch').accepted).toBe(false);
  });
  it.each(['Maokong Tea House', 'Alpha Cafe', 'Ruifang Night Market', 'Tea House Museum', 'Museum'])('retains a normally named venue %s', (name) => {
    expect(placeNameEvidence(name, name)).toMatchObject({ accepted: true, strength: 3, status: 'confirmed' });
  });
  it('rejects a directly injected different identity but trusts explicit preserved and saved IDs', () => {
    const bad = poi('Mountain Tea House', 'restaurant');
    const plan = { days: [{ date: input.days[0]!.date, visits: [visit] }] };
    const resolved = [{ date: input.days[0]!.date, visitIndex: 0, place: bad }];
    expect(validateResolvedPlan(plan, input, resolved).some((i) => i.issue === 'PLACE_MATCH_MISMATCH' && i.evidence?.reason === 'name_identity_conflict')).toBe(true);
    expect(validateResolvedPlan(plan, input, [{ ...resolved[0]!, identityAction: 'preserve' }]).some((i) => i.evidence?.reason === 'name_identity_conflict')).toBe(false);
    plan.days[0]!.visits = [{ ...visit, savedPlaceId: 'user-place' }];
    expect(validateResolvedPlan(plan, input, resolved).some((i) => i.evidence?.reason === 'name_identity_conflict')).toBe(false);
  });
  it.each(['tram_stop', 'light_rail_station', 'subway_station', 'bus_station', 'transit_stop', 'transit_depot'])('rejects a %s masquerading as a scenic visit', (primaryType) => {
    const p = row('Wharf'); const request = p.requested as AiPlannerVisit;
    const actual = { ...p.candidates.find((c) => c.primaryType === 'tram_stop')!, primaryType } as PlaceSearchCandidate;
    expect(selectPlaceCandidate(request, [actual], new Set())).toBeNull();
    expect(validateResolvedPlan({ days: [{ date: input.days[0]!.date, visits: [request] }] }, input, [{ date: input.days[0]!.date, visitIndex: 0, place: actual }]).some((i) => i.issue === 'PLACE_MATCH_MISMATCH' && i.evidence?.reason === 'transport_stop_for_tourism')).toBe(true);
  });
  it('does not count a transport stop as a valid meal in final validation', () => {
    const request = { ...visit, placeName: 'Alpha Station', mealType: 'lunch' as const };
    const issues = validateResolvedPlan({ days: [{ date: input.days[1]!.date, visits: [request] }] }, input, [{ date: input.days[1]!.date, visitIndex: 0, place: poi('Alpha Station', 'tram_stop') }]);
    expect(issues.some((i) => i.issue === 'MEAL_PURPOSE_MISMATCH')).toBe(true);
    expect(issues.some((i) => i.issue === 'MISSING_MEAL' && i.evidence?.mealType === 'lunch')).toBe(true);
  });
  it.each(['Historic Train Station', 'Maokong Gondola Station', 'Alpha Cable Car Station', 'Old Tram Station'])('allows an explicitly requested transport experience: %s', (name) => {
    expect(selectPlaceCandidate({ ...visit, mealType: null, placeName: name }, [poi(name, 'train_station')], new Set())?.name).toBe(name);
  });
  it('keeps a Korean museum alias unknown instead of declaring its identity confirmed', () => {
    const p = row('Jinguashi'); const evidence = placeNameEvidence(p.requested.placeName, '지우펀 금광 박물관');
    expect(evidence).toMatchObject({ status: 'unknown', strength: 1 });
  });
});

describe('recorded whole-pool audit', () => {
  it('retains all recorded d6 selections except the already documented Shifen/Caoling corrections', async () => {
    const { default: older } = await import('./fixtures/taipei-v25-replay.json');
    for (const p of older.candidatePools) {
      const selected = selectPlaceCandidate(p.requested as AiPlannerVisit, p.candidates, new Set(), older.input.trip.regions);
      if (!p.requested.placeName.includes('Caoling') && !p.requested.placeName.includes('Shifen')) expect(selected?.googlePlaceId).toBe(p.selected?.googlePlaceId);
      else expect(selected).not.toBeNull();
    }
  });
  it('keeps the three usable v24 single candidates and blocks the seven recorded bad candidates', async () => {
    const { default: older } = await import('./fixtures/taipei-v24-matches.json');
    for (const [i, p] of older.cases.entries()) {
      const selected = selectPlaceCandidate(p.visit as AiPlannerVisit, [p.candidate], new Set());
      expect(Boolean(selected)).toBe([0, 1, 4].includes(i));
    }
  });
  it('keeps the other latest pool selections stable after the four explicitly reviewed changes', () => {
    for (const p of fixture.candidatePools) {
      if (['Wharf', 'Maokong Gondola', 'Maokong Tea House', 'Ruifang Night Market'].some((part) => p.requested.placeName.includes(part))) continue;
      expect(selectPlaceCandidate(p.requested as AiPlannerVisit, p.candidates, new Set(), input.trip.regions)?.googlePlaceId).toBe(p.selected?.googlePlaceId);
    }
  });
});
