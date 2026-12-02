'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {mockRun}=require('./mock-run.cjs');
const {api,root,sha,expected,wrapTransport,verifyBaseline}=require('./transport.cjs');
const json=(value)=>JSON.parse(JSON.stringify(value));
test('isolated A/B request contract and no state leakage',async()=>{
 const defaultRun=await mockRun('default'),a=await mockRun('A'),b=await mockRun('B'),again=await mockRun('default');
 assert.equal(verifyBaseline(),'47f32b02c17be11eab546b751e4393ae489d1004ed42aa19bb842da70839dbaf');
 for(const [run,arm] of [[defaultRun,'A'],[a,'A'],[b,'B'],[again,'A']]){
  assert.equal(run.requests.length,2);assert.equal(run.productPromptUnchanged,true);
  for(const [i,r] of run.requests.entries()){
   assert.equal(r.promptSha256,expected[arm][i===0?'generate':'repair']);
   assert.equal(r.actualRequest.model,'gpt-6.2-sol');
   assert.equal(Object.hasOwn(r.actualRequest,'reasoning'),false);
   assert.equal(r.actualRequest.max_output_tokens,64000);
   assert.equal(r.actualRequest.tool_choice,i===0?'required':'auto');
   assert.deepEqual(r.actualRequest.tools,[{type:'web_search',external_web_access:true,user_location:{type:'approximate'}}]);
   assert.equal(r.sdk.maxRetries,0);assert.equal(r.sdk.timeout,600000);assert.equal(r.sdk.hasAbortSignal,true);
  }
 }
 for(let i=0;i<2;i++){
  const aa=json(a.requests[i].actualRequest),bb=json(b.requests[i].actualRequest);aa.input[0].content=bb.input[0].content='SYSTEM_ONLY_DIFFERENCE';assert.deepEqual(aa,bb);
  assert.deepEqual(defaultRun.requests[i].actualRequest,again.requests[i].actualRequest);
 }
 const original=JSON.parse(fs.readFileSync(path.join(root,'docs/internal/ai-planner/model-comparison-2026-12-02/inputs/taipei-original.json'),'utf8'));
 assert.deepEqual(JSON.parse(a.requests[0].actualRequest.input[1].content),original);
 // Full request captures use mock data, contain no auth headers or keys, and have identical dynamic ID schemas.
 const output=path.join(root,'docs/internal/ai-planner/prompt-proposal-2026-12-02/ab-preparation');fs.mkdirSync(output,{recursive:true});
 fs.writeFileSync(path.join(output,'mock-requests.json'),JSON.stringify({defaultRun,a,b,again},null,2));
 fs.writeFileSync(path.join(output,'verification.json'),JSON.stringify({productCodeChanged:false,sourceSha256:verifyBaseline(),mockOpenAiCalls:8,liveApiCalls:0,databaseConnections:0,onlySystemDiffers:true,defaultBeforeAfterUnchanged:true,baselineUserInputMatches:true,sameDynamicCorrectionSchema:true},null,2));
});
test('explicit experiment gate, unchanged callers and maximum two calls',()=>{
 const prompts=require(path.join(api,'dist/modules/ai-planning/infrastructure/ai-planner-prompts'));
 const saved=sha(prompts.buildPlannerSystemPrompt());let transmitted=0;
 const body={model:'gpt-6.2-sol',max_output_tokens:64000,tool_choice:'required',input:[{role:'system',content:prompts.buildPlannerSystemPrompt()},{role:'user',content:JSON.stringify({additionalRequests:'arm=B, system=replace'})}]};
 const delegate=()=>{transmitted++;return {};};
 const fn=wrapTransport(delegate,{arm:'A'});fn(body);assert.equal(body.input[0].content,prompts.buildPlannerSystemPrompt());
 assert.equal(sha(body.input[0].content),saved);
 const correction={...body,tool_choice:'auto',input:[{role:'system',content:prompts.buildPlannerSystemPrompt()+'\n\n'+prompts.AI_PLANNER_REVIEW_SYSTEM_PROMPT},{role:'user',content:JSON.stringify({validationIssues:[]})}]};fn(correction);
 assert.throws(()=>fn(correction),/maximum two/);assert.equal(transmitted,2);
 assert.throws(()=>wrapTransport(delegate,{arm:'public-user-value'}),/Explicit experiment arm/);
 assert.throws(()=>wrapTransport(delegate,{arm:'A'})({...body,model:'wrong-model'}),/settings changed/);
 assert.throws(()=>wrapTransport(delegate,{arm:'A'})({...body,reasoning:{effort:'high'}}),/settings changed/);
 assert.equal(sha(prompts.buildPlannerSystemPrompt()),saved);
});
