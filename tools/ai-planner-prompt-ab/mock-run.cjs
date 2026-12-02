'use strict';
const fs=require('node:fs'),path=require('node:path');
const {root,api,sha,verifyBaseline,install}=require('./transport.cjs');
require(path.join(api,'node_modules/reflect-metadata'));
async function mockRun(arm){
 const sourceSha256=verifyBaseline();
 const {ConfigService}=require(path.join(api,'node_modules/@nestjs/config'));
 const {OpenAiPlannerAdapter}=require(path.join(api,'dist/modules/ai-planning/infrastructure/openai-ai-planner.adapter'));
 const prompts=require(path.join(api,'dist/modules/ai-planning/infrastructure/ai-planner-prompts'));
 const fixture=require(path.join(api,'src/modules/ai-planning/domain/fixtures/taipei-model-unknown.json')).arms.b;
 const draft=structuredClone(fixture.generate),input=structuredClone(fixture.input);
 // These assessment facts are synthetic: the mock compares request construction, not travel feasibility.
 const resolvedVisits=draft.days.flatMap(day=>day.visits.map((visit,visitIndex)=>({date:day.date,visitIndex,visitId:day.date+'-'+visitIndex,place:{googlePlaceId:'mock-'+day.date+'-'+visitIndex,name:visit.placeName}})));
 const issues=[{date:draft.days[0].date,visitIndex:0,issue:'PLACE_IDENTITY_REQUIRES_REVIEW',severity:'review'}];
 const requests=[];const fetchBefore=globalThis.fetch;
 globalThis.fetch=async()=>{throw new Error('Network disabled in experiment mock');};
 const promptBefore=sha(prompts.buildPlannerSystemPrompt());
 const restore=install({arm,onRequest:r=>requests.push(r),delegate(body){
  const isGenerate=requests.length===1;
  const parsed=isGenerate?structuredClone(draft):{days:draft.days.map(day=>({date:day.date,visits:day.visits.map((visit,index)=>({...visit,sourceVisitId:day.date+'-'+index,placeAction:'preserve',requestEvidence:null}))}))};
  return {on(){return this;},async finalResponse(){return{id:'mock-'+requests.length,status:'completed',model:body.model,output_parsed:parsed,output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(parsed)}]}],usage:{input_tokens:1,output_tokens:1,total_tokens:2}};}};
 }});
 try{
  const config=new ConfigService({OPENAI_API_KEY:'mock-only-key',OPENAI_MODEL:'gpt-6.2-sol',OPENAI_TIMEOUT_MS:600000,OPENAI_MAX_OUTPUT_TOKENS:64000,OPENAI_MAX_RETRIES:0});
  const adapter=new OpenAiPlannerAdapter(config);let assessments=0;
  await adapter.generate(input,{generationId:'mock-'+arm,tripId:'mock',assess:async()=>{assessments++;return{issues:structuredClone(issues),resolvedVisits:structuredClone(resolvedVisits),execution:{status:'completed'}};}});
  if(requests.length!==2||assessments!==2)throw new Error('Both mock passes were not evaluated');
  if(sha(prompts.buildPlannerSystemPrompt())!==promptBefore)throw new Error('Product prompt export mutated');
  return {arm,mode:'mock_no_network_no_database',sourceSha256,requests,assessments,productPromptUnchanged:true};
 }finally{restore();globalThis.fetch=fetchBefore;}
}
module.exports={mockRun};
if(require.main===module)mockRun(process.argv[2]??'default').then(result=>{const directory=process.argv[3];if(directory){fs.mkdirSync(directory,{recursive:true,mode:0o700});fs.writeFileSync(path.join(directory,result.arm+'-requests.json'),JSON.stringify(result,null,2),{mode:0o600});}console.log(JSON.stringify({event:'experiment.mock_completed',arm:result.arm,calls:result.requests.length,sourceSha256:result.sourceSha256}));}).catch(error=>{console.error(error.message);process.exitCode=1;});
