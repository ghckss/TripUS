'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../../../..'),out=__dirname;
const ab=path.join(root,'docs/internal/ai-planner/prompt-proposal-2026-12-02/actual-comparison');
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const a=read(path.join(ab,'result-a.json')),b=read(path.join(ab,'result-b.json')),labels=read(path.join(out,'b-20-visits-audit.json'));
const {candidateEligibility,selectPlaceCandidate}=require(path.join(root,'apps/api/dist/modules/ai-planning/domain/place-candidate-selection'));
const {AiPlanningService}=require(path.join(root,'apps/api/dist/modules/ai-planning/application/ai-planning.service'));
const {ItineraryItemResponseDto}=require(path.join(root,'apps/api/dist/modules/itineraries/application/dto/itinerary.dto'));
const {verifyBaseline}=require(path.join(root,'tools/ai-planner-prompt-ab/transport.cjs'));
global.fetch=async()=>{throw new Error('Network forbidden in recorded audit')};
const results=[];async function check(name,fn){await fn();results.push({name,passed:true})}
(async()=>{
verifyBaseline();
for(const name of ['만라이 온천라멘 (滿來溫泉拉麵)','린산비 해안 산책로 (麟山鼻步道)','라오산둥 우육면 (老山東牛肉家常麵店)'])await check('recorded negative candidate is eligible and provisional: '+name,()=>{
 const d=a.traceRecords.find(r=>r.stage==='validation.place_candidates'&&r.data.requested.placeName===name).data;
 const e=candidateEligibility(d.requested,d.selected,['TW']);assert.equal(e.eligible,true);assert.equal(e.provisional,true);
 assert.equal(selectPlaceCandidate(d.requested,d.candidates,new Set(),[{latitude:25.0329694,longitude:121.5654177}],['TW']).googlePlaceId,d.selected.googlePlaceId);
});
await check('bridge real candidate is rejected despite independent official match',()=>{const d=b.traceRecords.find(r=>r.stage==='validation.place_candidates'&&r.data.requested.placeName==='白石湖吊橋').data;assert.equal(d.candidates.length,1);assert.equal(d.candidates[0].primaryType,'bridge');assert.equal(selectPlaceCandidate(d.requested,d.candidates,new Set(),[],['TW']),null);});
await check('recorded Hobe Fort remains rejected',()=>{const f=read(path.join(root,'docs/internal/ai-planner/model-comparison-2026-12-02/unknown-replay.json'));const p=f.arms.b.pools.find(p=>p.candidates.some(c=>c.place.name==='Hobe Fort'));assert(p);assert.equal(selectPlaceCandidate(p.requested,p.candidates.map(c=>c.place),new Set(),[],['TW']),null);});
await check('actual B stores 13 identity-unknown visits without public validation fields',()=>{const unknown=b.assessments.at(-1).issues.filter(i=>i.issue==='PLACE_IDENTITY_UNKNOWN');assert.equal(unknown.length,13);assert.equal(b.outcome.status,'generated');assert.equal(b.assessments.at(-1).issues.filter(i=>i.severity==='error').length,0);for(const i of b.final[0].itinerary.items){assert(!('identityEvidence'in i));assert(!('validationStatus'in i));assert(!('compatibilityEvidence'in i));}assert.equal(labels.length,20);});
await check('actual materialization admits a recorded wrong-place provisional selection after error-only checkpoint',async()=>{
 const d=a.traceRecords.find(r=>r.stage==='validation.place_candidates'&&r.data.requested.placeName==='린산비 해안 산책로 (麟山鼻步道)').data;
 const s=Object.create(AiPlanningService.prototype);const saved=[];s.places={create:x=>({...x,id:'audit-memory-place'}),save:async x=>{saved.push(x);return x},remove:async()=>{}};
 const r=await s.materializeVisits('audit-trip','대만',[{date:d.date,visits:[d.requested]}],[],new Set(),new Set([d.date]),new Set(),[{date:d.date,visitIndex:0,place:d.selected,identityEvidence:candidateEligibility(d.requested,d.selected,['TW']).identity,provenance:'ai_search'}]);
 assert.equal(saved[0].googlePlaceId,d.selected.googlePlaceId);assert.equal(r.placements.length,1);assert(!('identityEvidence'in saved[0]));assert(!('identityEvidence'in r.placements[0]));
 // This is materialization only; the full original A was rejected for other mandatory errors.
});
await check('public DTO drops injected internal evidence',()=>{const row=labels.find(r=>r.visitId==='visit-11');const dto=ItineraryItemResponseDto.fromEntity({id:'audit-item',savedPlaceId:row.savedPlace.id,savedPlace:row.providerPlace,date:row.date,position:0,scheduledTime:'14:00',durationMinutes:75,activitySummary:'walk',locked:false,source:'ai',visitStatus:null,rating:null,review:null,identityEvidence:row.identityEvidence,compatibilityEvidence:row.compatibilityEvidence});assert(!('identityEvidence'in dto));assert(!('compatibilityEvidence'in dto));assert.equal(dto.source,'ai');});
await check('explicit C1 simulation blocks all 13 independently-correct unknown B visits',()=>{const unknown=labels.filter(r=>r.identityEvidence?.status==='unknown');assert.equal(unknown.length,13);assert(unknown.every(r=>r.independentAudit.identityLabel==='A'));});
const policies={assumptions:'Offline projections only, not changed product behavior. C1 concretizes unspecified evidence-threshold policy by blocking every provisional/unknown identity.',B:{current:{save:true,warningsInResponse:0,identityUnknown:13},warn:{save:true,warnings:13,extraProviderCalls:0},C1:{save:false,blockedVisits:13,independentlySameAmongBlocked:13}},negativeCandidates:{current:{eligible:3,unknown:3,actualFullASaved:false},warn:{eligible:3,warningsIfOtherConstraintsPermit:3,wrongMatchNotPrevented:true},C1:{blocked:3}},normalRejectedCandidates:{bridge:1,HobeFort:1,scope:'separate selected case set, not part of 20-visit final denominator'}};
verifyBaseline();fs.writeFileSync(path.join(out,'recorded-check-results.json'),JSON.stringify({tests:results.length,results,policies,networkCalls:0,databaseConnections:0,sourceUnchanged:true},null,2)+'\n');console.log(JSON.stringify({tests:results.length,passed:results.every(r=>r.passed),sourceUnchanged:true}));
})().catch(e=>{console.error(e);process.exitCode=1});
