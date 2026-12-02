import {expect,it} from 'vitest';
import {validateResolvedPlan} from './plan-validation';
import fixture from './fixtures/taipei-model-unknown.json';
import {candidateEligibility,selectPlaceCandidate} from './place-candidate-selection';
import {countryCode,placeCountry,requestedCountries} from './place-geography';
import type {AiPlannerInput,AiPlannerVisit} from './ai-planner.port';
const input=fixture.arms.b.input as unknown as AiPlannerInput;
const pools=fixture.arms.b.candidatePools;
const row=(part:string)=>pools.find(p=>p.requested.placeName.includes(part))!;
const select=(part:string)=>{const p=row(part);return selectPlaceCandidate(p.requested as AiPlannerVisit,p.candidates,new Set(),input.trip.regions,requestedCountries(input));};
it('rejects the only recorded Hong Kong beach candidate using its explicit country suffix',()=>{
 const p=row('첸수이완');expect(p.candidates).toHaveLength(1);
 expect(placeCountry(p.candidates[0]!)).toMatchObject({code:'HK',basis:'explicit_address_country_suffix'});
 expect(select('첸수이완')).toBeNull();
});
it('does not treat the other restaurant as the requested bilingual restaurant',()=>expect(select('진즈훙')).toBeNull());
it('does not force a restaurant match from the recorded non-restaurant pool',()=>expect(select('쑹주위안')).toBeNull());
it('prefers a provisionally compatible actual wharf facility over the old street',()=>{
 const chosen=select('어인부두');expect(chosen).not.toBeNull();expect(chosen?.googlePlaceId).not.toBe(row('어인부두').selected?.googlePlaceId);
 expect(candidateEligibility(row('어인부두').requested as AiPlannerVisit,chosen!)).toMatchObject({eligible:true,provisional:true,identity:{status:'unknown'}});
});
it('uses structured country information before the formatted address',()=>{
 const p={...row('첸수이완').candidates[0]!,countryCode:'TW'};expect(placeCountry(p)).toMatchObject({code:'TW',basis:'provider_country_component'});
});
it('preserves explicit international visits and user saved identities',()=>{
 const p=row('첸수이완'),visit=p.requested as AiPlannerVisit;
 const countries=requestedCountries({...input,additionalRequests:'홍콩도 방문하고 싶어요'});
 expect(countries).toContain('HK');
 expect(candidateEligibility(visit,p.candidates[0]!,countries).compatibility.reason).not.toBe('explicit_country_conflict');
 expect(candidateEligibility({...visit,savedPlaceId:'user-selected'},p.candidates[0]!,['TW']).compatibility.reason).not.toBe('explicit_country_conflict');
});
it('does not infer a country from an ambiguous city-only address',()=>{
 expect(countryCode('타이베이')).toBeNull();expect(placeCountry({...row('첸수이완').candidates[0]!,address:'신베이시 싼즈구'}).code).toBeNull();
});
it('leaves market culture and snack bars subject to meal review instead of asserting a full meal',()=>{
 for(const part of ['Shilin','文化']){
  const p=fixture.arms.a.candidatePools.find(p=>p.requested.placeName.includes(part));expect(p).toBeDefined();
  const v=p!.requested as AiPlannerVisit;
  const issues=validateResolvedPlan({days:[{date:p!.date,visits:[v]}]},fixture.arms.a.input,[{date:p!.date,visitIndex:0,place:p!.selected}]);
  expect(issues).toContainEqual(expect.objectContaining({issue:'MEAL_SUITABILITY_REQUIRES_REVIEW'}));
 }
});
it('distinguishes explicit market dining from sightseeing language',()=>{
 const p=fixture.arms.a.candidatePools.find(p=>p.requested.placeName.includes('Shilin'))!;
 for(const [description,accepted] of [['야시장 음식으로 저녁 식사',true],['야시장 문화와 거리 풍경 관광',false]] as const){
  const v={...p.requested,description} as AiPlannerVisit;
  const issues=validateResolvedPlan({days:[{date:p.date,visits:[v]}]},fixture.arms.a.input,[{date:p.date,visitIndex:0,place:p.selected}]);
  expect(issues.some(i=>i.issue==='MEAL_SUITABILITY_REQUIRES_REVIEW')).toBe(!accepted);
 }
});
