import { describe, expect, it, vi } from 'vitest';
import { PlanAssessor } from './plan-assessor';
import { correctPlanTimes } from './plan-time-corrector';
import fixture from '../domain/fixtures/taipei-v25-replay.json';
import type { AiPlannerInput, AiPlannerOutput } from '../domain/ai-planner.port';
describe('recorded v25 full provider evidence without live calls',()=>{
 it('matches Caoling but leaves never-requested routes unknown and does not claim a valid trip',async()=>{
  const input=fixture.input as AiPlannerInput,plan=fixture.generate as AiPlannerOutput;
  const search=vi.fn((name:string,destination:string)=>Promise.resolve(structuredClone(fixture.candidatePools.find(p=>p.requested.placeName===name&&`${p.requested.regionName}, ${input.trip.destination}`===destination)?.candidates??[])));
  const transit=vi.fn((q:{originGooglePlaceId:string;destinationGooglePlaceId:string;departureTime:string})=>Promise.resolve(structuredClone(fixture.routes.find(r=>r.origin?.googlePlaceId===q.originGooglePlaceId&&r.destination?.googlePlaceId===q.destinationGooglePlaceId&&r.departureTime===q.departureTime)?.route??null)));
  const assessor=new PlanAssessor(input,{search} as never,{transit} as never);
  const context={signal:new AbortController().signal,deadlineMs:Date.now()+60000};
  const result=await assessor.assess(plan,context);
  const match=result.resolvedVisits.find(r=>r.date==='2026-11-06'&&r.visitIndex===1)!;
  expect(match.place?.primaryType).toBe('hiking_area');
  expect(result.issues).not.toContainEqual(expect.objectContaining({issue:'PLACE_MATCH_FAILED',date:'2026-11-06',visitIndex:1}));
  for(const visitIndex of [1,2]) expect(result.issues).toContainEqual(expect.objectContaining({issue:'ROUTE_UNKNOWN',date:'2026-11-06',visitIndex}));
  expect(result.issues.filter(i=>i.severity==='error')).toHaveLength(10);
  const corrected=await correctPlanTimes(plan,result,input,assessor.assess.bind(assessor),context);
  expect(corrected.plan).toBe(plan);
  expect(search).toHaveBeenCalledTimes(16);
 });
});
