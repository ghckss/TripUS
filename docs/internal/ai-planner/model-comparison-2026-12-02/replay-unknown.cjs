const fs=require('fs');const root=process.cwd();const dir=root+'/docs/internal/ai-planner/model-comparison-2026-12-02/';
const {PlanAssessor}=require(root+'/apps/api/dist/modules/ai-planning/application/plan-assessor');
const {candidateEligibility,selectPlaceCandidate}=require(root+'/apps/api/dist/modules/ai-planning/domain/place-candidate-selection');
const {requestedCountries}=require(root+'/apps/api/dist/modules/ai-planning/domain/place-geography');
const {interpretCorrection}=require(root+'/apps/api/dist/modules/ai-planning/domain/plan-correction');
const {compareAssessments}=require(root+'/apps/api/dist/modules/ai-planning/domain/assessment-comparison');
const {placeNameEvidence}=require(root+'/apps/api/dist/modules/ai-planning/domain/place-name-evidence');
const {placeCompatibility}=require(root+'/apps/api/dist/modules/ai-planning/domain/place-compatibility');
const fixture=require(root+'/apps/api/src/modules/ai-planning/domain/fixtures/taipei-model-unknown.json');
(async()=>{const report={mode:'recorded providers only; no network and no database',arms:{}};
for(const arm of ['a','b']){
 const f=fixture.arms[arm],input=f.input,plan=f.generate,recorded=require(dir+'result-'+arm+'.json');const records=recorded.traceRecords;
 const routes=records.filter(r=>r.stage==='validation.route').map(r=>r.data);
 const search={search:async(name,region)=>structuredClone(f.candidatePools.find(p=>p.requested.placeName===name&&`${p.requested.regionName}, ${input.trip.destination}`===region)?.candidates??[])};
 const routing={transit:async(q)=>structuredClone(routes.find(r=>r.origin?.googlePlaceId===q.originGooglePlaceId&&r.destination?.googlePlaceId===q.destinationGooglePlaceId&&r.departureTime===q.departureTime&&r.requestedMode===q.travelMode)?.route??null)};
 const context={signal:new AbortController().signal,deadlineMs:Date.now()+60000};const assessor=new PlanAssessor(input,search,routing);
 const initial=await assessor.assess(plan,context);const preserved=await assessor.assess(structuredClone(plan),{...context,identities:initial.resolvedVisits.map(r=>({date:r.date,visitIndex:r.visitIndex,sourceVisitId:r.visitId,action:'preserve'}))});
 const used=new Map();const pools=f.candidatePools.map(p=>{const ids=used.get(p.date)??new Set();used.set(p.date,ids);const selected=selectPlaceCandidate(p.requested,p.candidates,ids,input.trip.regions,requestedCountries(input));if(selected)ids.add(selected.googlePlaceId);return {...p,previous:p.selected,selected,changed:p.selected?.googlePlaceId!==selected?.googlePlaceId,candidates:p.candidates.map(c=>({place:c,...candidateEligibility(p.requested,c,requestedCountries(input))}))};});
 const requestRecord=records.find(r=>r.stage==='repair.request'||r.stage==='review.request');const correctionRequest=JSON.parse(requestRecord.data.messages.find(m=>m.role==='user').content);
 const response=records.find(r=>r.stage==='repair.response'||r.stage==='review.response');
 const originalAssessment={issues:correctionRequest.validationIssues,resolvedVisits:correctionRequest.resolvedVisits};
 const gate=interpretCorrection(response.data.parsed,correctionRequest.draft,originalAssessment,input);
 let independent={gateIssues:gate.issues,scope:'original correction request draft, original visit IDs and original resolved places; not applied to the newly matched draft'};
 if(gate.issues.length){independent.execution={status:'not_executed',reason:'correction_gate_failed'};independent.comparison=compareAssessments(originalAssessment,{issues:[],resolvedVisits:[],execution:independent.execution});}
 else{
  const original=new PlanAssessor(input,search,routing);
  // Offline restoration only: the production public interface does not restore cross-request IDs.
  for(const r of originalAssessment.resolvedVisits){const v=correctionRequest.draft.days.find(d=>d.date===r.date).visits[r.visitIndex];original.identities.set(r.visitId,{date:r.date,place:r.place,provenance:'ai_search',identityEvidence:r.place?placeNameEvidence(v.placeName,r.place.name,r.place.address):undefined,compatibilityEvidence:r.place?placeCompatibility(v,r.place,requestedCountries(input)):undefined});}
  independent.assessment=await original.assess(gate.plan,{...context,identities:gate.identities});independent.execution=independent.assessment.execution;independent.comparison=compareAssessments(originalAssessment,independent.assessment);
 }
 const count=issues=>issues.filter(i=>i.issue==='PLACE_IDENTITY_UNKNOWN').length;
 const invalidated=routes.filter(r=>pools.some(p=>p.changed&&p.previous&&(r.origin?.googlePlaceId===p.previous.googlePlaceId||r.destination?.googlePlaceId===p.previous.googlePlaceId)));
 report.arms[arm]={generationId:f.generationId,pools,initial,preserved,independentOriginalRepair:independent,invalidatedRecordedRouteEvidence:invalidated,summary:{pools:pools.length,changed:pools.filter(p=>p.changed).length,matched:pools.filter(p=>p.selected).length,unknown:pools.filter(p=>p.selected&&candidateEligibility(p.requested,p.selected).provisional).length,identityUnknownBefore:count(initial.issues),identityUnknownPreserve:count(preserved.issues),physicalErrors:initial.issues.filter(i=>i.severity==='error').length,routeUnknown:initial.issues.filter(i=>i.issue==='ROUTE_UNKNOWN').length,invalidatedRouteRecords:invalidated.length,independentGateErrors:gate.issues.length,independentPhysicalExecution:independent.execution.status}};
}
fs.writeFileSync(dir+'unknown-replay.json',JSON.stringify(report,null,2));console.log(JSON.stringify(Object.fromEntries(Object.entries(report.arms).map(([k,v])=>[k,v.summary])),null,2));})();
