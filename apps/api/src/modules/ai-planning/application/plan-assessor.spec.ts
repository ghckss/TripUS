import { describe, expect, it, vi } from 'vitest';
import { PlanAssessor, localDeparture, requestedTravelMode } from './plan-assessor';
import type { AiPlannerInput, AiPlannerVisit } from '../domain/ai-planner.port';
const date = '2026-11-05';
const visit: AiPlannerVisit = { savedPlaceId: null, placeName: 'A', regionName: 'Taipei', startTime: '10:00', durationMinutes: 60, mealType: null, description: '관광' };
const input: AiPlannerInput = { additionalRequests: null, trip: { title: 'Taipei', destination: 'Taiwan', regions: [], timezone: 'Asia/Taipei', startDate: date,endDate:date,startPoint:null,endPoint:null,lodgings:[] }, places:[],days:[{date,startLodging:null,endLodging:null}] };
function setup(duration = 45) {
 const search = vi.fn().mockImplementation((name: string) => Promise.resolve([{ googlePlaceId:name,name,primaryType:'park',latitude:25,longitude:121,regularOpeningHours:null }]));
 const transit = vi.fn().mockResolvedValue({ durationMinutes: duration, distanceMeters:3000,travelMode:'public_transit',isFallback:false });
 const assessor = new PlanAssessor(input,{ search } as never,{ transit });
 const context = { signal:new AbortController().signal,deadlineMs:Date.now()+60000 };
 const plan = { days:[{ date,visits:[visit,{ ...visit,placeName:'B',startTime:'11:30' }] }] };
 return { search,transit,assessor,context,plan };
}
describe('place and route assessment', () => {
 it('compares actual duration with available minutes and shares unchanged results', async () => {
  const { assessor,context,plan,transit,search } = setup();
  expect((await assessor.assess(plan,context)).issues).toContainEqual(expect.objectContaining({issue:'INSUFFICIENT_TRAVEL_TIME',severity:'error',evidence:expect.objectContaining({gapMinutes:30,insufficientMinutes:15}) as unknown}));
  await assessor.assess({days:[{date,visits:[visit,{...plan.days[0]!.visits[1]!,startTime:'12:00'}]}]},context);
  expect(search).toHaveBeenCalledTimes(2);expect(transit).toHaveBeenCalledTimes(1);
  expect(transit).toHaveBeenCalledWith(expect.objectContaining({departureTime:'2026-11-05T03:00:00.000Z',travelMode:undefined,fallbackTravelModes:[]}));
 });
 it('recalculates a changed departure while reusing matching', async () => {
  const { assessor,context,plan,transit,search } = setup();await assessor.assess(plan,context);
  plan.days[0]!.visits[0]!.durationMinutes=90;await assessor.assess(plan,context);
  expect(search).toHaveBeenCalledTimes(2);expect(transit).toHaveBeenCalledTimes(2);
 });
 it('does not invent travel time or opening hours on unavailable providers', async () => {
  const { assessor,context,plan,transit } = setup();transit.mockResolvedValue(null);
  const result = await assessor.assess(plan,context);
  expect(result.issues.filter((i)=>i.severity==='error')).toEqual([]);
  expect(result.issues).toContainEqual(expect.objectContaining({issue:'ROUTE_UNKNOWN',severity:'unknown'}));
  expect(result.issues).toContainEqual(expect.objectContaining({issue:'OPENING_HOURS_UNKNOWN',severity:'unknown'}));
 });
 it('does not drop matching failures or cross-country boundaries', async () => {
  const { assessor,context,plan,search } = setup();search.mockResolvedValueOnce([]);
  expect((await assessor.assess(plan,context)).issues).toContainEqual(expect.objectContaining({issue:'PLACE_MATCH_FAILED'}));
 });
 it('passes existing rejected candidate names and reasons to Repair without treating them as matches', async () => {
  const { assessor,context,plan,search } = setup();
  search.mockResolvedValue([{googlePlaceId:'other',name:'Different Restaurant',primaryType:'restaurant',address:'Taiwan',latitude:25,longitude:121}]);
  const result=await assessor.assess(plan,context);
  expect(result.resolvedVisits.every(r=>r.place===null)).toBe(true);
  expect(result.issues).toContainEqual(expect.objectContaining({issue:'PLACE_MATCH_FAILED',evidence:expect.objectContaining({searchCandidates:[expect.objectContaining({name:'Different Restaurant',googlePlaceId:'other',eligible:false,eligibilityReason:expect.any(String) as unknown})]}) as unknown}));
  expect(search).toHaveBeenCalledTimes(2);
 });
 it('keeps an unsupported international boundary unknown without changing user input', async () => {
  const { search,transit,context,plan }=setup();
  transit.mockResolvedValue(null);
  const boundary={name:'인천국제공항',time:'09:00',address:'대한민국 인천',latitude:37.46,longitude:126.44,googlePlaceId:'incheon'};
  const brief={...input,trip:{...input.trip,startPoint:boundary}};
  const assessment=await new PlanAssessor(brief,{search} as never,{transit}).assess(plan,context);
  expect(assessment.issues).toContainEqual(expect.objectContaining({issue:'ROUTE_UNKNOWN',severity:'unknown',visitIndex:0}));
  expect(brief.trip.startPoint).toEqual(boundary);
 });
 it('honors cancellation before launching searches', async () => {
  const { assessor,context,plan,search } = setup();context.signal=AbortSignal.abort();
  await expect(assessor.assess(plan,context)).rejects.toBeDefined();expect(search).not.toHaveBeenCalled();
 });
 it('converts local wall time using the timezone without fixed-offset assumptions', () => {
  expect(localDeparture(date,660,'Asia/Taipei')).toBe('2026-11-05T03:00:00.000Z');
  expect(localDeparture('2026-07-01',660,'Europe/Paris')).toBe('2026-07-01T09:00:00.000Z');
  expect(localDeparture(date,660,'invalid')).toBeNull();
 });
 it('optimizes the default across modes and recognizes explicit whole-trip preferences', () => {
  expect(requestedTravelMode(null)).toBeUndefined();
  expect(requestedTravelMode('렌터카로 여행')).toBe('car');
  expect(requestedTravelMode('렌터카 없이 여행')).toBe('public_transit');
  expect(requestedTravelMode('도보로만 이동')).toBe('walking');
  expect(requestedTravelMode('대중교통만 이용')).toBe('public_transit');
  expect(requestedTravelMode('첫날 렌터카 이용')).toBeUndefined();
 });
});

describe('stable correction identities', () => {
 it('keeps the Google ID across time, order, description, spelling and region changes', async () => {
  const {assessor,plan,context,search}=setup();const first=await assessor.assess(plan,context);
  const corrected={days:[{date,visits:[{...plan.days[0]!.visits[1]!,startTime:'10:00',regionName:'Other region',description:'다른 표현'},{...visit,placeName:'Translated Alias',startTime:'12:00',regionName:'Other City'}]}]};
  const result=await assessor.assess(corrected,{...context,identities:[{date,visitIndex:0,sourceVisitId:first.resolvedVisits[1]!.visitId!,action:'preserve'},{date,visitIndex:1,sourceVisitId:first.resolvedVisits[0]!.visitId!,action:'preserve'}]});
  expect(result.resolvedVisits.map(r=>r.place?.googlePlaceId)).toEqual(['B','A']);expect(search).toHaveBeenCalledTimes(2);
 });
 it('searches an intentional replacement and records old and new IDs', async () => {
  const {assessor,plan,context,search}=setup();const first=await assessor.assess(plan,context);
  plan.days[0]!.visits[0]!.placeName='Replacement Park';
  const result=await assessor.assess(plan,{...context,identities:first.resolvedVisits.map(r=>({date,visitIndex:r.visitIndex,sourceVisitId:r.visitId!,action:r.visitIndex===0?'replace':'preserve'}))});
  expect(search).toHaveBeenCalledTimes(3);expect(result.resolvedVisits[0]).toMatchObject({previousGooglePlaceId:'A',place:{googlePlaceId:'Replacement Park'},identityAction:'replace'});
 });
});
it('trusts an authorized saved ID even when the model uses a different display alias', async()=>{
 const {context,plan,transit,search}=setup();plan.days[0]!.visits=[{...visit,savedPlaceId:'saved',placeName:'Different English Alias'}];
 const place={googlePlaceId:'known',name:'Original Name',address:'City',primaryType:'park',latitude:25,longitude:121};
 const brief={...input,places:[{id:'saved',name:place.name,address:'City',latitude:25,longitude:121,tag:'attraction',preference:'normal',note:null}]};
 const assessor=new PlanAssessor(brief,{search} as never,{transit},new Map([['saved',place]]));
 expect((await assessor.assess(plan,context)).resolvedVisits[0]!.place?.googlePlaceId).toBe('known');expect(search).not.toHaveBeenCalled();
});
it('retains provisional identity evidence across time and description changes without a new search',async()=>{
 const {context,transit}=setup();
 const query={...visit,placeName:'Blue Waterfall',description:'폭포 관광'};
 const search=vi.fn().mockResolvedValue([{googlePlaceId:'translated',name:'푸른 폭포',primaryType:'waterfall',address:'Taiwan',latitude:25,longitude:121}]);
 const assessor=new PlanAssessor(input,{search} as never,{transit});
 const first=await assessor.assess({days:[{date,visits:[query]}]},context);
 expect(first.resolvedVisits[0]?.identityEvidence?.status).toBe('unknown');
 const second=await assessor.assess({days:[{date,visits:[{...query,startTime:'12:00',description:'다르게 설명'}]}]},{...context,identities:[{date,visitIndex:0,sourceVisitId:first.resolvedVisits[0]!.visitId!,action:'preserve'}]});
 expect(second.resolvedVisits[0]).toMatchObject({place:{googlePlaceId:'translated'},provenance:'ai_search',identityEvidence:first.resolvedVisits[0]!.identityEvidence});
 expect(second.issues).toContainEqual(expect.objectContaining({issue:'PLACE_IDENTITY_UNKNOWN'}));
 expect(second.issues).toContainEqual(expect.objectContaining({issue:'PLACE_IDENTITY_REQUIRES_REVIEW',severity:'review'}));
 expect(search).toHaveBeenCalledTimes(1);
 search.mockResolvedValue([{googlePlaceId:'new',name:'New Park',primaryType:'park',address:'Taiwan',latitude:25,longitude:121}]);
 const third=await assessor.assess({days:[{date,visits:[{...query,placeName:'New Park'}]}]},{...context,identities:[{date,visitIndex:0,sourceVisitId:first.resolvedVisits[0]!.visitId!,action:'replace'}]});
 expect(third.resolvedVisits[0]).toMatchObject({previousGooglePlaceId:'translated',place:{googlePlaceId:'new'},identityEvidence:{status:'confirmed'}});
 expect(third.issues.some(i=>i.issue==='PLACE_IDENTITY_UNKNOWN')).toBe(false);
 expect(search).toHaveBeenCalledTimes(2);
});
