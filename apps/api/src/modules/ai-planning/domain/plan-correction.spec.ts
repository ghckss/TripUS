import { describe, expect, it } from 'vitest';
import { createCorrectionSchema, interpretCorrection, type CorrectionVisit } from './plan-correction';
import type { AiPlannerInput, AiPlannerOutput, AiPlannerVisit } from './ai-planner.port';
import type { PlanAssessment } from './plan-validation';
const date='2026-11-05';
const visit:AiPlannerVisit={savedPlaceId:null,placeName:'Original Restaurant',regionName:'City',startTime:'12:00',durationMinutes:60,description:'식사',mealType:'lunch'};
const input:AiPlannerInput={additionalRequests:'자연 중심으로 여유롭게',trip:{title:'Trip',destination:'Country',regions:[],timezone:'Asia/Taipei',startDate:date,endDate:date,startPoint:null,endPoint:null,lodgings:[]},places:[],days:[{date,startLodging:null,endLodging:null}]};
const draft:AiPlannerOutput={days:[{date,visits:[visit,{...visit,placeName:'Healthy Restaurant',startTime:'18:00',mealType:'dinner'}]}]};
const a:PlanAssessment={issues:[{issue:'OUTSIDE_OPENING_HOURS',severity:'error',date,visitIndex:0}],resolvedVisits:[{date,visitIndex:0,visitId:'one',place:null},{date,visitIndex:1,visitId:'two',place:null}]};
const cv=(index:number,more:Partial<CorrectionVisit>={}):CorrectionVisit=>({...draft.days[0]!.visits[index]!,sourceVisitId:index===0?'one':'two',placeAction:'preserve',requestEvidence:null,...more});
const raw=(...visits:CorrectionVisit[]):AiPlannerOutput=>({days:[{date,visits}]});
describe('minimal correction contract',()=>{
 it('requires explicit source identity and action only in the internal correction schema',()=>{
  expect(createCorrectionSchema(input,['one','two']).safeParse(draft).success).toBe(false);
  expect(createCorrectionSchema(input,['one','two']).safeParse(raw(cv(0),cv(1))).success).toBe(true);
 });
 it('canonicalizes spelling and region corrections while preserving the original place identity',()=>{
  const r=interpretCorrection(raw(cv(0,{placeName:'Qingcaiyuan',regionName:'Other region',startTime:'13:00'}),cv(1)),draft,a,input);
  expect(r.issues).toEqual([]);expect(r.plan.days[0]!.visits[0]).toMatchObject({placeName:visit.placeName,regionName:visit.regionName,startTime:'13:00'});
  expect(r.plan.days[0]!.visits[0]).not.toHaveProperty('sourceVisitId');
 });
 it('limits healthy visits even with additionalRequests and requires a specific quoted request for semantic changes',()=>{
  expect(interpretCorrection(raw(cv(0),cv(1,{startTime:'19:00'})),draft,a,input).issues).toContainEqual(expect.objectContaining({issue:'UNRELATED_VISIT_CHANGED'}));
  expect(interpretCorrection(raw(cv(0),cv(1,{startTime:'19:00',requestEvidence:'여유롭게'})),draft,a,input).issues).toEqual([]);
  expect(interpretCorrection(raw(cv(0),cv(1,{startTime:'19:00',requestEvidence:'invented requirement'})),draft,a,input).issues).not.toEqual([]);
 });
 it('rejects duplicate identities, healthy deletions and unexplained replacements',()=>{
  expect(interpretCorrection(raw(cv(0),cv(0)),draft,a,input).issues).toContainEqual(expect.objectContaining({issue:'INVALID_VISIT_IDENTITY'}));
  expect(interpretCorrection(raw(cv(0)),draft,a,input).issues).toContainEqual(expect.objectContaining({issue:'UNRELATED_VISIT_REMOVED'}));
  expect(interpretCorrection(raw(cv(0),cv(1,{placeAction:'replace',placeName:'New'})),draft,a,input).issues).toContainEqual(expect.objectContaining({issue:'UNJUSTIFIED_PLACE_REPLACEMENT'}));
 });
 it('never moves a confirmed reservation even with a semantic justification',()=>{
  const booked={days:[{date,visits:[{...visit,description:'확정 예약'},draft.days[0]!.visits[1]!]}]};
  expect(interpretCorrection(raw(cv(0,{startTime:'13:00',requestEvidence:'여유롭게'}),cv(1)),booked,a,input).issues).toContainEqual(expect.objectContaining({issue:'FIXED_VISIT_CHANGED'}));
 });
 it('allows replacing either endpoint of an infeasible route, but not an unknown route',()=>{
  const routes:PlanAssessment={...a,issues:[{issue:'INSUFFICIENT_TRAVEL_TIME',severity:'error',date,visitIndex:1}]};
  const replacements=raw(cv(0,{placeAction:'replace',placeName:'Nearby Lunch'}),cv(1,{placeAction:'replace',placeName:'Nearby Dinner'}));
  expect(interpretCorrection(replacements,draft,routes,input).issues).toEqual([]);
  expect(interpretCorrection(replacements,draft,{...routes,issues:[{issue:'ROUTE_UNKNOWN',severity:'unknown',date,visitIndex:1}]},input).issues).toContainEqual(expect.objectContaining({issue:'UNJUSTIFIED_PLACE_REPLACEMENT'}));
 });
 it('does not turn Hallasan reservation advice into a confirmed booking when replacing a failed match',()=>{
  const advisory={days:[{date,visits:[{...visit,placeName:'한라산 성판악탐방로',description:'탐방 예약과 기상·통제 확인이 필요하며, 아이젠과 방한 장비, 점심을 준비하세요.'},draft.days[0]!.visits[1]!]}]};
  const failed:PlanAssessment={...a,issues:[{issue:'PLACE_MATCH_FAILED',severity:'error',date,visitIndex:0}]};
  expect(interpretCorrection(raw(cv(0,{placeAction:'replace',placeName:'성판악탐방안내소'}),cv(1)),advisory,failed,input).issues).toEqual([]);
 });
 it('allows only an adjacent preserved visit start time to adapt to replacement of a failed match',()=>{
  const failed:PlanAssessment={...a,issues:[{issue:'PLACE_MATCH_FAILED',severity:'error',date,visitIndex:0}]};
  const replace=cv(0,{placeAction:'replace',placeName:'Matched Restaurant'});
  expect(interpretCorrection(raw(replace,cv(1,{startTime:'18:10'})),draft,failed,input).issues).toEqual([]);
  expect(interpretCorrection(raw(replace,cv(1,{startTime:'18:10',durationMinutes:30})),draft,failed,input).issues).toContainEqual(expect.objectContaining({issue:'UNRELATED_VISIT_CHANGED'}));
  expect(interpretCorrection(raw(replace,cv(1,{placeAction:'replace',placeName:'Unrelated Restaurant'})),draft,failed,input).issues).toContainEqual(expect.objectContaining({issue:'UNJUSTIFIED_PLACE_REPLACEMENT'}));
 });
 it('still protects a saved confirmed booking against route-driven replacement',()=>{
  const saved={...input,places:[{id:'booked-place',name:visit.placeName,address:null,latitude:null,longitude:null,tag:'restaurant',preference:'must_visit',note:'12:00 예약'}]};
  const booked={days:[{date,visits:[{...visit,savedPlaceId:'booked-place'},draft.days[0]!.visits[1]!]}]};
  const routes:PlanAssessment={...a,issues:[{issue:'INSUFFICIENT_TRAVEL_TIME',severity:'error',date,visitIndex:1}]};
  expect(interpretCorrection(raw(cv(0,{placeAction:'replace',placeName:'Nearby Lunch'}),cv(1)),booked,routes,saved).issues).toContainEqual(expect.objectContaining({issue:'FIXED_VISIT_CHANGED'}));
 });
});
it('never deletes a booked visit just because its date has an objective error',()=>{
 const booked={days:[{date,visits:[{...visit,description:'확정 예약'},draft.days[0]!.visits[1]!]}]};
 expect(interpretCorrection(raw(cv(1)),booked,a,input).issues).toContainEqual(expect.objectContaining({issue:'FIXED_VISIT_REMOVED'}));
});
