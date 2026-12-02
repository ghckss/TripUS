import {expect,it,vi} from 'vitest';
import fixture from '../domain/fixtures/taipei-model-unknown.json';
import {PlanAssessor} from './plan-assessor';
import type {AiPlannerInput,AiPlannerOutput} from '../domain/ai-planner.port';
it.each(['a','b'] as const)('retains identity uncertainty through a full recorded %s Generate preserve pass without re-querying',async(arm)=>{
 const f=fixture.arms[arm],input=f.input as unknown as AiPlannerInput,plan=f.generate as AiPlannerOutput;
 const search=vi.fn((name:string,region:string)=>Promise.resolve(structuredClone(f.candidatePools.find(p=>p.requested.placeName===name&&`${p.requested.regionName}, ${input.trip.destination}`===region)?.candidates??[])));
 const assessor=new PlanAssessor(input,{search} as never,undefined);
 const context={signal:new AbortController().signal,deadlineMs:Date.now()+60000};
 const before=await assessor.assess(plan,context),calls=search.mock.calls.length;
 const after=await assessor.assess(structuredClone(plan),{...context,identities:before.resolvedVisits.map(r=>({date:r.date,visitIndex:r.visitIndex,sourceVisitId:r.visitId!,action:'preserve'}))});
 const unknown=(a:typeof before)=>a.issues.filter(i=>i.issue==='PLACE_IDENTITY_UNKNOWN');
 expect(unknown(before)).toHaveLength(arm==='a'?8:13);
 expect(unknown(after)).toEqual(unknown(before));
 expect(after.resolvedVisits.map(r=>r.place?.googlePlaceId)).toEqual(before.resolvedVisits.map(r=>r.place?.googlePlaceId));
 expect(search).toHaveBeenCalledTimes(calls);
 expect(after.execution).toEqual({status:'completed'});
});
