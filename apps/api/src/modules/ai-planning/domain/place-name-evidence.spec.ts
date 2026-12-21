import { describe, expect, it } from 'vitest';
import { placeNameEvidence } from './place-name-evidence';
import { selectPlaceCandidate } from './place-candidate-selection';
import fixture from './fixtures/taipei-v25-caoling.json';
import type { AiPlannerVisit } from './ai-planner.port';
describe('comparable language name evidence',()=>{
 it.each([
  ['草嶺古道 (Caoling Historic Trail)','Caoling Historic Trail'],
  ['草嶺古道 (Caoling Historic Trail)','草嶺古道'],
  ['Caoling Historic Trail (草嶺古道)','Caoling Historic Trail'],
  ['Caoling Historic Trail','草嶺古道 (Caoling Historic Trail)'],
  ['Caoling Historic Trail','Caoling Historic Trail'],
 ])('matches %s against %s without adding translated tokens to the denominator',(a,b)=>expect(placeNameEvidence(a,b).accepted).toBe(true));
 it('keeps the distinctive threshold and branch information',()=>{
  for(const [a,b] of [['Caoling Historic Trail','Historic Trail'],['Caoling Historic Trail','Other Historic Trail'],['Alpha Park (East Entrance)','Alpha Park West Entrance'],['Alpha Park (Branch North)','Alpha Park Branch South']] as const) expect(placeNameEvidence(a,b).accepted).toBe(false);
 });
 it('confirms Korean spacing variants without merging different names or branches',()=>{
  for(const [a,b] of [['성산일출봉','성산 일출봉'],['서귀포매일올레시장','서귀포 매일올레시장']] as const)
   expect(placeNameEvidence(a,b)).toMatchObject({status:'confirmed',strength:3});
  expect(placeNameEvidence('성산일출봉','다른 일출봉').status).not.toBe('confirmed');
  expect(placeNameEvidence('맛집 (본점)','맛집 분점').accepted).toBe(false);
 });
 it('uses the recorded Generate and Repair candidate pools',()=>{
  for(const row of fixture.cases){
   const actual=selectPlaceCandidate(row.requested,row.candidates,new Set());
   expect(actual?.primaryType).toBe('hiking_area');
   expect(placeNameEvidence(row.requested.placeName,actual!.name).comparisons.find(c=>c.distinctive.includes('caoling'))).toMatchObject({numerator:1,denominator:1,coverage:1});
  }
 });
 it('retains incompatible purpose, explicit district and tunnel exclusion for multilingual names',()=>{
  const row=fixture.cases[0]!;const v=row.requested as AiPlannerVisit,p=row.candidates[0]!;
  expect(selectPlaceCandidate(v,[{...p,primaryType:'restaurant'}],new Set())).toBeNull();
  expect(selectPlaceCandidate({...v,regionName:'North District'},[{...p,address:'South District'}],new Set())).toBeNull();
  expect(selectPlaceCandidate(v,[{...p,name:'Old Caoling Tunnel',primaryType:'transportation_service'}],new Set())).toBeNull();
 });
});
