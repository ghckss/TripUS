import { describe, expect, it } from 'vitest';
import { placeCompatibility } from './place-compatibility';
import { selectPlaceCandidate } from './place-candidate-selection';
import { validateResolvedPlan } from './plan-validation';
import type { AiPlannerInput, AiPlannerVisit } from './ai-planner.port';
const visit: AiPlannerVisit = { savedPlaceId:null,placeName:'Qingtiangang Grassland',regionName:'Yangmingshan',description:'초원 산책 트레킹 사진',mealType:null,startTime:'12:00',durationMinutes:60 };
const candidate = {googlePlaceId:'recorded-restaurant',name:'青菜園',address:'Taipei',primaryType:'taiwanese_restaurant',latitude:25,longitude:121};
describe('shared purpose and explicit region compatibility (synthetic candidate combinations)',()=>{
 it('rejects a restaurant for a nature visit in selection and direct final validation',()=>{
  expect(placeCompatibility(visit,candidate).status).toBe('incompatible');
  expect(selectPlaceCandidate(visit,[candidate],new Set())).toBeNull();
  const input={trip:{startDate:'2026-11-05',endDate:'2026-11-05'},additionalRequests:null} as AiPlannerInput;
  expect(validateResolvedPlan({days:[{date:'2026-11-05',visits:[visit]}]},input,[{date:'2026-11-05',visitIndex:0,place:candidate}])).toContainEqual(expect.objectContaining({issue:'PLACE_MATCH_MISMATCH',severity:'error'}));
 });
 it.each([['Coffee Cafe','cafe'],['Dessert Bakery','bakery'],['Tea House','tea_house'],['Brewery Tour','brewery']])('allows a non-meal %s experience', (placeName,primaryType)=>{
  const v={...visit,placeName,description:'Experience'};const p={...candidate,name:placeName,primaryType};
  expect(placeCompatibility(v,p).status).not.toBe('incompatible');
  expect(selectPlaceCandidate(v,[p],new Set())).toEqual(p);
 });
 it('excludes an explicit wrong district even when it is the only same-name result',()=>{
  const v={...visit,placeName:'Riverside Park',regionName:'North District'};
  const bad={...candidate,name:v.placeName,address:'South District, City',primaryType:'park'};
  const good={...bad,googlePlaceId:'right',address:'North District, City'};
  expect(selectPlaceCandidate(v,[bad],new Set())).toBeNull();
  expect(selectPlaceCandidate(v,[bad,good],new Set())).toEqual(good);
 });
 it('does not infer a conflict from translated regions, parent cities, or distant day trips',()=>{
  for(const regionName of ['北區','Taipei','Yehliu']) expect(placeCompatibility({...visit,regionName},{...candidate,primaryType:'park',address:'North District, New Taipei City',latitude:26}).status).not.toBe('incompatible');
 });
 it('keeps missing types and complex facilities uncertain',()=>{
  expect(placeCompatibility(visit,{...candidate,primaryType:null}).status).toBe('unknown');
  expect(placeCompatibility(visit,{...candidate,primaryType:'tourist_attraction'}).status).toBe('unknown');
 });
});
it.each([['平溪區','新北市平溪區'],['Da’an District','Daan District']])('preserves the same district across hierarchy and punctuation %s', (regionName,address)=>{
 expect(placeCompatibility({...visit,regionName},{...candidate,primaryType:'park',address}).status).not.toBe('incompatible');
});
