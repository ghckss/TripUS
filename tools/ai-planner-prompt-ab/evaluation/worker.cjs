'use strict';
require('./offline-guard.cjs');
const path=require('node:path');
const {api,root,ab,read,canonical,config,transform,manifest,quality,inputFromBrief,traceInventory,estimate,status}=require('./core.cjs');
require(api+'/node_modules/reflect-metadata');
const {ConfigService}=require(api+'/node_modules/@nestjs/config');
const {OpenAiPlannerAdapter}=require(api+'/dist/modules/ai-planning/infrastructure/openai-ai-planner.adapter');
const {Responses}=require(api+'/node_modules/openai/resources/responses/responses.js');
function stream(parsed,model){return{on(){return this;},async finalResponse(){return{id:'offline-response',status:'completed',model,output_parsed:parsed,output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(parsed)}]}],usage:{input_tokens:1,output_tokens:1,total_tokens:2}};}};}
async function mock(c,fixture){
 const input=structuredClone(fixture.input??inputFromBrief(fixture.brief)),requests=[];let assessments=0;if(c.scenario==='no_review')input.additionalRequests=null;
 const draft={days:input.days.map(d=>({date:d.date,visits:[{savedPlaceId:null,placeName:'合成公園',regionName:input.trip.destination,startTime:d.isFirstDay&&input.trip.startPoint?.time==='15:00'?'16:00':fixture.id==='daytrip'?'13:00':'11:00',durationMinutes:60,description:'Synthetic park walk, not real recommendation',mealType:null}]}))};
 if(fixture.id==='reserved')draft.days[0].visits[0]={...draft.days[0].visits[0],placeName:'예약공원',savedPlaceId:input.places[0].id,startTime:'14:00'};
 const original=Responses.prototype.stream;
 Responses.prototype.stream=function(body,options){const pass=requests.length?'repair':'generate';if(requests.length>=c.maxCalls)throw Error('Call limit');const actual=transform(body,c,pass);requests.push({pass,request:actual,sdk:{maxRetries:this._client.maxRetries,timeout:this._client.timeout,abortSignal:options.signal instanceof AbortSignal}});if(pass!=='generate'&&c.scenario==='review_failure')throw Error('Synthetic review failure');const output=pass==='generate'?(c.scenario==='invalid_draft'?{days:[]}:draft):{days:draft.days.map(d=>({...d,visits:d.visits.map((v,i)=>({...v,sourceVisitId:d.date+'-'+i,placeAction:'preserve',requestEvidence:null}))}))};return stream(structuredClone(output),actual.model);};
 try{const adapter=new OpenAiPlannerAdapter(new ConfigService({OPENAI_API_KEY:'offline-not-secret',OPENAI_MODEL:'gpt-6.2-sol',OPENAI_TIMEOUT_MS:c.timeoutMs,OPENAI_MAX_RETRIES:0,OPENAI_MAX_OUTPUT_TOKENS:c.maxOutputTokens}));let output,error;
 try{output=await adapter.generate(input,{generationId:'offline-'+fixture.id,tripId:'offline',assess:async plan=>{assessments++;return{issues:c.scenario==='no_review'?[]:[{date:input.days[0].date,visitIndex:0,issue:'PLACE_IDENTITY_REQUIRES_REVIEW',severity:'review'}],resolvedVisits:plan.days.flatMap(d=>d.visits.map((v,i)=>({date:d.date,visitIndex:i,visitId:d.date+'-'+i,place:{googlePlaceId:'synthetic-'+d.date+'-'+i,name:v.placeName}}))),execution:{status:'completed'}};}});}catch(e){error=e.name+': '+e.message;}
 return{mode:'mock',manifest:manifest(c,input),fixture:fixture.id,origin:fixture.origin,synthetic:true,requests,assessments,error:error??null,quality:output?quality(output,input,fixture.requirements):status('not_executed',error),generatedOutput:output??null,physicalVerification:status('not_executed','assessor uses synthetic review issue; no real hours/routes'),networkCalls:0};
 }finally{Responses.prototype.stream=original;}
}
async function replayAdapter(c,input,actualRequests,responses,assessments){
 const {RecordedTransport,FixtureMiss}=require('./core.cjs');
 const transport=new RecordedTransport(actualRequests.map((r,i)=>({kind:'openai',request:r.actualRequest,response:responses[i]})));
 const original=Responses.prototype.stream;let calls=0,fixtureMiss=null,assessmentCalls=0;
 Responses.prototype.stream=function(body){const pass=calls++?'repair':'generate';const actual=transform(body,c,pass);try{return stream(transport.request('openai',actual).parsed,actual.model);}catch(e){fixtureMiss={kind:'openai',pass,reason:e.message};throw e;}};
 try{const adapter=new OpenAiPlannerAdapter(new ConfigService({OPENAI_API_KEY:'offline',OPENAI_MODEL:'gpt-6.2-sol',OPENAI_TIMEOUT_MS:c.timeoutMs,OPENAI_MAX_RETRIES:0,OPENAI_MAX_OUTPUT_TOKENS:c.maxOutputTokens}));
 let adopted=null,error=null;
 try{adopted=await adapter.generate(input,{generationId:'recorded-replay',tripId:'offline',assess:async plan=>{
  const i=assessmentCalls++,expectedPlan=responses[i===0?0:1]?.parsed;
  const normalize=x=>({days:x.days.map(d=>({...d,visits:d.visits.map(({sourceVisitId,placeAction,requestEvidence,...v})=>v)}))});
  if(!expectedPlan||canonical(normalize(plan))!==canonical(normalize(expectedPlan))){fixtureMiss={kind:'assessment',reason:'plan differs from captured assessment input'};throw new FixtureMiss('assessment');}
  return structuredClone(assessments[i===0?0:assessments.length-1]);
 }});}catch(e){error=e.name+': '+e.message;}
 return{status:fixtureMiss?'not_executed':error?'fail':'pass',scope:'current adapter with exact SDK request lookup and recorded assessment ports; NOT fresh physical/full pipeline validation',requestsAttempted:calls,exactResponsesUsed:transport.used.size,fixtureMiss,error,adoptedDays:adopted?.days??null};
 }finally{Responses.prototype.stream=original;}
}
async function recorded(c,arm){
 const data=read(path.join(ab,'result-'+arm.toLowerCase()+'.json')),evaluation=read(path.join(ab,arm+'-evaluation.json')),brief=read(path.join(ab,'input-original.json')),input=inputFromBrief(brief);
 const gen=read(path.join(ab,arm+'-generate-original.json')),repair=read(path.join(ab,arm+'-repair.response-original.json'));
 const schemaPlan=x=>x.days?x:x.output_parsed??x.parsed;
 const generate=schemaPlan(gen),repaired=schemaPlan(repair);
 const independent={generate:quality(generate,input,{sameDay:[['野柳','十分','九份']]}),repair:repaired?quality({days:repaired.days.map(d=>({...d,visits:d.visits.map(({sourceVisitId,placeAction,requestEvidence,...v})=>v)}))},input):status('not_executed','missing parsed Repair')};
 const normalize=p=>({days:p.days.map(d=>({...d,visits:d.visits.map(({sourceVisitId,placeAction,requestEvidence,...v})=>v)}))});
 const {validateResolvedPlan}=require(api+'/dist/modules/ai-planning/domain/plan-validation');
 const finalAssessment=data.assessments.at(-1);
 const currentResolvedEvaluation=arm==='B'?{status:'completed',scope:'pure current validateResolvedPlan only; route HTTP not replayed',issues:validateResolvedPlan(normalize(repaired),input,finalAssessment.resolvedVisits)}:status('not_executed','Repair gate failed; not reported as zero errors');
 const {candidateEligibility,selectPlaceCandidate}=require(api+'/dist/modules/ai-planning/domain/place-candidate-selection');
 const candidateReplay=data.traceRecords.filter(r=>r.stage==='validation.place_candidates').map(r=>({requested:r.data.requested,recordedId:r.data.selected?.googlePlaceId??null,currentId:selectPlaceCandidate(r.data.requested,r.data.candidates,new Set(),[],['TW'])?.googlePlaceId??null,scope:'independent candidate selection; not original pipeline selected-ID state'}));
 const actualRequests=read(path.join(ab,arm+'-actual-requests.json'));
 const {RecordedTransport}=require('./core.cjs');
 const exactOpenAi=new RecordedTransport(actualRequests.map((r,i)=>({kind:'openai',request:r.actualRequest,response:i===0?gen:repair})));
 const requestPairs=actualRequests.map(r=>({pass:r.pass,promptHashMatches:r.promptSha256===require('./core.cjs').sha(r.actualRequest.input[0].content),responseId:exactOpenAi.request('openai',r.actualRequest).responseId}));
 const adapterReplay=await replayAdapter({...c,arm},input,actualRequests,[gen,repair],data.assessments);
 const routeEvidence=data.traceRecords.filter(r=>r.stage==='validation.route').map(r=>({date:r.data.date,visitIndex:r.data.visitIndex,origin:r.data.origin?.googlePlaceId??null,destination:r.data.destination?.googlePlaceId??null,departureTime:r.data.departureTime,mode:r.data.requestedMode,gapMinutes:r.data.gapMinutes,route:r.data.route,insufficientMinutes:r.data.insufficientMinutes,verification:r.data.route?'recorded_route_result':'unknown'}));
 const ids=finalAssessment.resolvedVisits.map(v=>v.place?.googlePlaceId).filter(Boolean),duplicatePlaceIds=[...new Set(ids.filter((id,i)=>ids.indexOf(id)!==i))];
 const independentLabels=arm==='B'?{scope:'only exact historical B generation and audited venue/area identity; no transfer to new outputs',generationId:data.generationId,labels:read(root+'/docs/internal/ai-planner/place-accuracy-audit-2026-12-02/b-20-visits-audit.json').map(v=>({visitId:v.visitId,label:v.independentAudit.identityLabel}))}:null;
 const prices=read(path.join(__dirname,'prices.json'));
 const snapshot=arm==='B'?await require('./snapshot.cjs').replaySnapshot():status('not_applicable','historical A was rejected before storage');
 return{mode:'recorded',manifest:manifest({...c,mode:'recorded',arm},input),generationId:data.generationId,historicalSourceSha256:data.sourceSha256,historicalObservations:{durationMs:data.durationMs,calls:data.calls.map(x=>({pass:x.pass,elapsedMs:x.elapsedMs,model:x.model,usage:x.usage})),usage:data.usage,apiCounts:data.realApiCounts,outcome:data.outcome,gate:evaluation.gate,repairAssessmentStatus:evaluation.repairAssessmentStatus,assessmentCounts:data.assessmentCounts,correctionComparison:data.correctionComparison},independentCurrentStructuralEvaluation:independent,currentResolvedEvaluation,candidateReplay,requestPairs,adapterReplay,routeEvidence,duplicatePlaceIds,independentLabels,providerInventory:traceInventory(data.traceRecords),fullPipelineReplay:status('not_executed','raw provider responses missing; historical Repair request must not be treated as current request'),finalPhysicalValidation:arm==='A'?status('not_executed','historical correction gate failed'):status('pass',{scope:'historical observed mandatory errors only',unknownNotCleared:true}),verification:snapshot,cost:estimate(data.usage,data.realApiCounts.web,prices['gpt-6.2-sol']),terraEqualUsageScenario:{...estimate(data.usage,data.realApiCounts.web,prices['gpt-6.1-terra']),kind:'same_usage_hypothesis_not_actual_Terra',cacheWritePriceUnconfirmed:true},repairChanges:evaluation.repairChanges,networkCalls:0};
}
async function main(){const c=config(JSON.parse(process.argv[2])),fixture=read(path.join(__dirname,'fixtures',process.argv[3]+'.json'));const result=c.mode==='mock'?await mock(c,fixture):await recorded(c,c.arm);console.log('OFFLINE_RESULT='+JSON.stringify(result));}
if(require.main===module)main().catch(e=>{console.error(e.stack);process.exitCode=1;});
module.exports={mock,recorded};
