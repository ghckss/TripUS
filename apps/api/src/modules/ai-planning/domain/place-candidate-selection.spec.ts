import { describe, expect, it } from 'vitest';
import { selectPlaceCandidate } from './place-candidate-selection';
import fixture from './fixtures/taipei-v24-matches.json';
import type { AiPlannerVisit } from './ai-planner.port';
import type { PlaceSearchCandidate } from '../../places/domain/place-search.port';
const cases = fixture.cases;
const pick = (phase: string, name: string) => cases.find((c) => c.phase === phase && c.visit.placeName === name)!;
describe('v24 fixed provider evidence candidate regression', () => {
  it('rejects a national park for the restaurant even with food description and uses the other existing candidate', () => {
    const good = pick('generate', 'Qingcaiyuan (竹子湖 青菜園)');
    const bad = pick('repair', 'Qingcaiyuan');
    expect(selectPlaceCandidate(bad.visit as AiPlannerVisit, [bad.candidate, good.candidate] as PlaceSearchCandidate[], new Set())?.googlePlaceId).toBe(good.candidate.googlePlaceId);
    expect(selectPlaceCandidate(bad.visit as AiPlannerVisit, [bad.candidate] as PlaceSearchCandidate[], new Set())).toBeNull();
  });
  it('never maps the trail or food street to a transportation tunnel', () => {
    for (const name of ['Caoling Historic Trail', 'Fulong Old Street']) {
      const bad = pick('generate', name);
      expect(selectPlaceCandidate(bad.visit as AiPlannerVisit, [bad.candidate] as PlaceSearchCandidate[], new Set())).toBeNull();
    }
  });
  it('uses the real old street instead of a bus stop', () => {
    const good = pick('generate', 'Jiufen Old Street'), bad = pick('repair', 'Jiufen Old Street');
    expect(selectPlaceCandidate(bad.visit as AiPlannerVisit, [bad.candidate, good.candidate] as PlaceSearchCandidate[], new Set())?.primaryType).toBe('tourist_attraction');
  });
  it('does not substitute a landmark for a same-region riverside park', () => {
    const good = pick('generate', 'Tamsui Riverside Park'), bad = pick('repair', 'Tamsui Riverside Park');
    expect(selectPlaceCandidate(bad.visit as AiPlannerVisit, [bad.candidate] as PlaceSearchCandidate[], new Set())).toBeNull();
    expect(selectPlaceCandidate(good.visit as AiPlannerVisit, [good.candidate] as PlaceSearchCandidate[], new Set())).not.toBeNull();
  });
  it('uses aliases and addresses and penalizes a conflicting ID without another provider call', () => {
    const v = pick('generate', 'Jiufen Old Street').visit as AiPlannerVisit;
    const make = (id: string, address: string) => ({ googlePlaceId: id, name: 'Jiufen Old Street 九份老街', address, primaryType: 'tourist_attraction', latitude: 25, longitude: 121 });
    expect(selectPlaceCandidate(v, [make('wrong','Other City'),make('right',v.regionName)], new Set(['wrong']))?.googlePlaceId).toBe('right');
  });
});
