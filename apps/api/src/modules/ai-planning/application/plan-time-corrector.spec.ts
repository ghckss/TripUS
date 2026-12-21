import type { PlaceSearchCandidate } from '../../places/domain/place-search.port';
import { describe, expect, it, vi } from 'vitest';
import { correctPlanTimes } from './plan-time-corrector';
import { PlanAssessor } from './plan-assessor';
import type { AiPlannerInput, AiPlannerOutput, AiPlannerVisit } from '../domain/ai-planner.port';
const date = '2026-11-05';
const visit: AiPlannerVisit = { savedPlaceId: null, placeName: 'Garden Alpha', regionName: 'City', description: '산책', mealType: null, startTime: '08:00', durationMinutes: 60 };
function setup(starts = ['08:00','11:00']) {
 const input: AiPlannerInput = { additionalRequests: null, trip: {title:'Trip',destination:'Country',regions:[],timezone:'Asia/Taipei',startDate:date,endDate:date,startPoint:null,endPoint:null,lodgings:[]},places:[],days:[{date,startLodging:null,endLodging:null}] };
 const search = vi.fn().mockImplementation((name: string) => Promise.resolve([{googlePlaceId:name,name,primaryType:'park',latitude:25,longitude:121, regularOpeningHours:{periods:[{open:{day:4,hour:9,minute:0},close:{day:4,hour:17,minute:0}}],weekdayDescriptions:[]}}]));
 const transit = vi.fn().mockResolvedValue({durationMinutes:30,distanceMeters:1000,travelMode:'public_transit',isFallback:false});
 const assessor = new PlanAssessor(input,{search} as never,{transit});
 const context = {signal:new AbortController().signal,deadlineMs:Date.now()+60000};
 const plan: AiPlannerOutput = {days:[{date,visits:starts.map((startTime,i) => ({...visit,placeName:`Garden ${['Alpha','Beta','Gamma'][i]}`,startTime}))}]};
 return {input,search,transit,assessor,context,plan};
}
describe('bounded server time correction', () => {
 it('moves a preopening visit, preserving IDs, purpose, dwell and unaffected visits', async () => {
  const x=setup();const assessment=await x.assessor.assess(x.plan,x.context);
  const result=await correctPlanTimes(x.plan,assessment,x.input,x.assessor.assess.bind(x.assessor),x.context);
  expect(result.plan.days[0]!.visits[0]!.startTime).toBe('09:00');
  expect(result.plan.days[0]!.visits[1]).toEqual(x.plan.days[0]!.visits[1]);
  expect(result.plan.days[0]!.visits.map(v=>v.durationMinutes)).toEqual([60,60]);
  expect(result.assessment.resolvedVisits.map(r=>r.place?.googlePlaceId)).toEqual(assessment.resolvedVisits.map(r=>r.place?.googlePlaceId));
  expect(x.search).toHaveBeenCalledTimes(2);expect(x.transit).toHaveBeenCalledTimes(2);
  expect(x.plan.days[0]!.visits[0]!.startTime).toBe('08:00');
 });
 it('uses existing slack and does not shift every subsequent visit', async () => {
  const x=setup(['09:00','10:15','13:00']);const a=await x.assessor.assess(x.plan,x.context);
  const r=await correctPlanTimes(x.plan,a,x.input,x.assessor.assess.bind(x.assessor),x.context);
  expect(r.assessment.issues.filter(i=>i.severity==='error')).toEqual([]);
  expect(r.plan.days[0]!.visits[2]!.startTime).toBe('13:00');
  expect(r.plan.days[0]!.visits[1]!.startTime).toBe('10:30');
 });
 it('respects a fixed reservation and returns the original when the opening and route cannot fit', async () => {
  const x=setup(['08:00','10:00']);x.plan.days[0]!.visits[1]!.description='확정 예약';
  const a=await x.assessor.assess(x.plan,x.context);
  expect((await correctPlanTimes(x.plan,a,x.input,x.assessor.assess.bind(x.assessor),x.context)).plan).toBe(x.plan);
 });
 it('can correct opening-time errors when a generated description only advises checking reservations',async()=>{
  const x=setup();x.plan.days[0]!.visits[0]!.description='탐방 예약과 기상·통제 확인이 필요합니다.';
  const a=await x.assessor.assess(x.plan,x.context);
  const r=await correctPlanTimes(x.plan,a,x.input,x.assessor.assess.bind(x.assessor),x.context);
  expect(r.plan.days[0]!.visits[0]!.startTime).toBe('09:00');
  expect(r.plan.days[0]!.visits[0]!.durationMinutes).toBe(60);
  expect(r.assessment.issues.filter(i=>i.severity==='error')).toEqual([]);
 });
 it('respects trip boundaries and explicit global activity window', async () => {
  const x=setup(['08:00','11:00']);x.input.additionalRequests='매일 09~11시 사이에만 관광';
  const a=await x.assessor.assess(x.plan,x.context);
  expect((await correctPlanTimes(x.plan,a,x.input,x.assessor.assess.bind(x.assessor),x.context)).plan).toBe(x.plan);
 });
 it('rejects new errors and bounds revalidation when later departure changes the route', async () => {
  const x=setup();const a=await x.assessor.assess(x.plan,x.context);
  x.transit.mockResolvedValue({durationMinutes:600,distanceMeters:999,travelMode:'public_transit',isFallback:false});
  expect((await correctPlanTimes(x.plan,a,x.input,x.assessor.assess.bind(x.assessor),x.context)).plan).toBe(x.plan);
  expect(x.transit.mock.calls.length).toBeLessThanOrEqual(3);
 });
 it('leaves regular closures, bad meals and unknown routes for existing repair and review', async () => {
  const x=setup();const a=await x.assessor.assess(x.plan,x.context);a.issues.push({issue:'MISSING_MEAL',severity:'error',date});
  const assess=vi.fn();expect((await correctPlanTimes(x.plan,a,x.input,assess,x.context)).plan).toBe(x.plan);expect(assess).not.toHaveBeenCalled();
 });
 it('never changes a locked interval or an ambiguous date-specific fixed time', async () => {
  const x=setup(['08:00','10:00']);const a=await x.assessor.assess(x.plan,x.context);
  expect((await correctPlanTimes(x.plan,a,x.input,x.assessor.assess.bind(x.assessor),x.context,[{date,start:9*60,end:17*60}])).plan).toBe(x.plan);
  x.input.additionalRequests='첫날 10시에 방문';expect((await correctPlanTimes(x.plan,a,x.input,x.assessor.assess.bind(x.assessor),x.context)).plan).toBe(x.plan);
 });
});

import routeFixture from '../domain/fixtures/taipei-v24-route.json';
it('reproduces the actual v24 preopening and 148-minute route together without changing the two POIs', async () => {
 const x=setup();x.plan={days:[{date:routeFixture.date,visits:routeFixture.visits}]};
 x.search.mockImplementation((name:string)=>Promise.resolve([routeFixture.places[name===routeFixture.visits[0]!.placeName?0:1]]));
 x.transit.mockResolvedValue(routeFixture.route);
 const a=await x.assessor.assess(x.plan,x.context);
 expect(a.issues).toContainEqual(expect.objectContaining({issue:'OUTSIDE_OPENING_HOURS'}));
 expect(a.issues).toContainEqual(expect.objectContaining({issue:'INSUFFICIENT_TRAVEL_TIME',evidence:expect.objectContaining({gapMinutes:90,insufficientMinutes:58}) as unknown}));
 const result=await correctPlanTimes(x.plan,a,x.input,x.assessor.assess.bind(x.assessor),x.context);
 expect(result.assessment.issues.filter(i=>i.severity==='error')).toEqual([]);
 expect(result.plan.days[0]!.visits.map(v=>v.durationMinutes)).toEqual([90,60]);
 expect(result.assessment.resolvedVisits.map(r=>r.place?.googlePlaceId)).toEqual(routeFixture.places.map(p=>p.googlePlaceId));
 expect(x.search).toHaveBeenCalledTimes(2);
});
it('does not certify a correction when its new departure has no route estimate', async()=>{
 const x=setup();const a=await x.assessor.assess(x.plan,x.context);x.transit.mockResolvedValue(null);
 expect((await correctPlanTimes(x.plan,a,x.input,x.assessor.assess.bind(x.assessor),x.context)).plan).toBe(x.plan);
});
it('corrects a time-only date while preserving another date requiring place repair',async()=>{
 const x=setup();const a=await x.assessor.assess(x.plan,x.context);
 const other='2026-11-06';x.input.days.push({date:other,startLodging:null,endLodging:null});x.plan.days.push({date:other,visits:[{...visit,startTime:'12:00'}]});
 const complete=await x.assessor.assess(x.plan,x.context);
 a.resolvedVisits=complete.resolvedVisits;a.routeLegs=complete.routeLegs;
 a.issues.push({date:other,visitIndex:0,issue:'PLACE_MATCH_FAILED',severity:'error'});
 const reassess=vi.fn(async(plan:AiPlannerOutput,context:Parameters<typeof x.assessor.assess>[1])=>{
  const result=await x.assessor.assess(plan,context);
  return {...result,issues:[...result.issues.filter(i=>i.date!==other),{date:other,visitIndex:0,issue:'PLACE_MATCH_FAILED',severity:'error' as const}]};
 });
 const r=await correctPlanTimes(x.plan,a,x.input,reassess,x.context);
 expect(r.plan.days[0]!.visits[0]!.startTime).toBe('09:00');
 expect(r.plan.days[1]).toEqual(x.plan.days[1]);
 expect(r.assessment.issues.filter(i=>i.severity==='error')).toEqual([{date:other,visitIndex:0,issue:'PLACE_MATCH_FAILED',severity:'error'}]);
});
it('rejects a newly introduced error on another date rather than comparing only error counts',async()=>{
 const x=setup();const a=await x.assessor.assess(x.plan,x.context);
 const reassess=vi.fn(async(plan:AiPlannerOutput,context:Parameters<typeof x.assessor.assess>[1])=>{
  const result=await x.assessor.assess(plan,context);
  result.issues.push({date:'2026-11-06',visitIndex:0,issue:'PLACE_MATCH_MISMATCH',severity:'error',evidence:{reason:'new_conflict'}});
  return result;
 });
 const r=await correctPlanTimes(x.plan,a,x.input,reassess,x.context);
 expect(r.plan).toBe(x.plan);
});
it('keeps an unrelated unknown boundary route and unknown hours while correcting a known leg',async()=>{
 const x=setup(['09:00','10:15','14:00']);
 const originalSearch=x.search.getMockImplementation()!;
 x.search.mockImplementation(async(name:string)=>{
  const rows=await originalSearch(name) as PlaceSearchCandidate[];
  return name.includes('Gamma')?rows.map((p)=>({...p,regularOpeningHours:null})):rows;
 });
 x.input.trip.startPoint={name:'Unsupported international origin',address:null,latitude:null,longitude:null,time:'08:00'};
 const a=await x.assessor.assess(x.plan,x.context);
 expect(a.issues).toContainEqual(expect.objectContaining({issue:'ROUTE_UNKNOWN',visitIndex:0}));
 const r=await correctPlanTimes(x.plan,a,x.input,x.assessor.assess.bind(x.assessor),x.context);
 expect(r.plan.days[0]!.visits.map(v=>v.startTime)).toEqual(['09:00','10:30','14:00']);
 expect(r.assessment.issues).toContainEqual(expect.objectContaining({issue:'ROUTE_UNKNOWN',visitIndex:0}));
 expect(r.assessment.issues).toContainEqual(expect.objectContaining({issue:'OPENING_HOURS_UNKNOWN',visitIndex:2}));
 expect(r.assessment.issues.filter(i=>i.severity==='error')).toEqual([]);
 expect(x.search).toHaveBeenCalledTimes(3);
 // Moving Beta changes its departure to Gamma; the incoming leg to Beta reuses its unchanged departure.
 expect(x.transit).toHaveBeenCalledTimes(3);
});
it('does not move a visit whose own opening hours are unknown',async()=>{
 const x=setup(['09:00','10:15']);const a=await x.assessor.assess(x.plan,x.context);
 a.resolvedVisits[1]!.place!.regularOpeningHours=null;
 expect((await correctPlanTimes(x.plan,a,x.input,x.assessor.assess.bind(x.assessor),x.context)).plan).toBe(x.plan);
});
it('never moves or shortens an outdoor hike using the visitor-centre office hours',async()=>{
 const x=setup(['09:00','10:15']);
 x.plan.days[0]!.visits[1]={...x.plan.days[0]!.visits[1]!,description:'왕복 등반합니다.',durationMinutes:600};
 const originalSearch=x.search.getMockImplementation()!;
 x.search.mockImplementation(async(name:string)=>{
  const rows=await originalSearch(name) as PlaceSearchCandidate[];
  return name.includes('Beta')?rows.map(p=>({...p,primaryType:'visitor_center'})):rows;
 });
 const a=await x.assessor.assess(x.plan,x.context);
 expect(a.issues).toContainEqual(expect.objectContaining({issue:'OPENING_HOURS_UNKNOWN',visitIndex:1}));
 const result=await correctPlanTimes(x.plan,a,x.input,x.assessor.assess.bind(x.assessor),x.context);
 expect(result.plan).toBe(x.plan);expect(result.plan.days[0]!.visits[1]!.durationMinutes).toBe(600);
 expect(result.assessment.issues).toContainEqual(expect.objectContaining({issue:'INSUFFICIENT_TRAVEL_TIME'}));
});
it('rejects worsening an existing error on another date',async()=>{
 const x=setup();const a=await x.assessor.assess(x.plan,x.context);
 a.issues.push({date:'2026-11-06',visitIndex:1,issue:'INSUFFICIENT_TRAVEL_TIME',severity:'error',evidence:{insufficientMinutes:2}});
 const assess=async(plan:AiPlannerOutput,context:Parameters<typeof x.assessor.assess>[1])=>{
  const r=await x.assessor.assess(plan,context);r.issues.push({date:'2026-11-06',visitIndex:1,issue:'INSUFFICIENT_TRAVEL_TIME',severity:'error',evidence:{insufficientMinutes:20}});return r;
 };
 expect((await correctPlanTimes(x.plan,a,x.input,assess,x.context)).plan).toBe(x.plan);
});
import { timeCorrectionImpact } from './plan-time-corrector';
it('tracks changed arrival slack independently of changed departure time',()=>{
 const x=setup(['09:00','10:15','14:00']);const after=structuredClone(x.plan);after.days[0]!.visits[1]!.startTime='10:30';
 const legs=[{date,visitIndex:0,durationMinutes:null},{date,visitIndex:1,durationMinutes:30},{date,visitIndex:2,durationMinutes:30}];
 expect(timeCorrectionImpact(x.plan,after,legs).map(l=>l.visitIndex)).toEqual([1,2]);
});
it('rejects a moved visit becoming unknown during final reassessment',async()=>{
 const x=setup();const a=await x.assessor.assess(x.plan,x.context);
 const assess=async(plan:AiPlannerOutput,context:Parameters<typeof x.assessor.assess>[1])=>{
  const r=await x.assessor.assess(plan,context);r.issues.push({date,visitIndex:0,issue:'OPENING_HOURS_UNKNOWN',severity:'unknown'});return r;
 };
 expect((await correctPlanTimes(x.plan,a,x.input,assess,x.context)).plan).toBe(x.plan);
});
