'use strict';
// This module is loaded only by the local experiment runner. Product prompt exports are never changed.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const root=path.resolve(__dirname,'../..');
const api=path.join(root,'apps/api');
const baseline=require('../../docs/internal/ai-planner/stability-baseline-2026-12-02/baseline.json');
const proposal=path.join(root,'docs/internal/ai-planner/prompt-proposal-2026-12-02');
const sha=(value)=>crypto.createHash('sha256').update(value).digest('hex');
const expected={A:{generate:'ff003678c0e6e37f08919f707c8d191e1afac74a65ffb1eda297e2b13641eb91',repair:'ad991e15b3babc5991828d45332fa102a94795aac7b9ef082b7e8e790af64693'},B:{generate:'4821b8803f0ed614d5a0be905eba28cbe34ee4c0ce6e5ecdbced472aabd9e175',repair:'20f6324e39811165ef9bbb7c11d5a777f34a7a024dff602134b9a3d141db38c8'}};
function verifyBaseline(){
 for(const file of [...baseline.files,...baseline.fixtureHashes]) if(sha(fs.readFileSync(path.join(root,file.file)))!==file.sha256)throw new Error('Baseline changed: '+file.file);
 const prompts=require(path.join(api,'dist/modules/ai-planning/infrastructure/ai-planner-prompts'));
 if(sha(prompts.buildPlannerSystemPrompt())!==expected.A.generate||sha(prompts.buildPlannerSystemPrompt()+'\n\n'+prompts.AI_PLANNER_REVIEW_SYSTEM_PROMPT)!==expected.A.repair)throw new Error('Built prompt differs from source baseline');
 return baseline.sourceSha256;
}
function loadPrompts(arm){
 if(!['A','B','default'].includes(arm))throw new Error('Explicit experiment arm required');
 const prefix=arm==='B'?'proposed':'original';
 const generate=fs.readFileSync(path.join(proposal,prefix+'-generate.txt'),'utf8');
 const supplement=fs.readFileSync(path.join(proposal,prefix+'-repair-supplement.txt'),'utf8');
 const repair=generate+'\n\n'+supplement;
 const hashes=expected[arm==='default'?'A':arm];
 if(sha(generate)!==hashes.generate||sha(repair)!==hashes.repair)throw new Error('Unapproved experiment prompt');
 if(repair!==fs.readFileSync(path.join(proposal,prefix+'-repair-full.txt'),'utf8'))throw new Error('Prompt combination differs');
 return {generate,repair};
}
function wrapTransport(delegate,{arm,onRequest=()=>{}}){
 const selected=loadPrompts(arm);let calls=0;
 return function(body,options){
  const index=++calls;if(index>2)throw new Error('Experiment maximum two OpenAI calls exceeded');
  const pass=index===1?'generate':'repair';
  if(!Array.isArray(body.input)||body.input[0]?.role!=='system'||sha(body.input[0].content)!==expected.A[pass])throw new Error('Unexpected product prompt at transport boundary');
  if(body.model!=='gpt-6.2-sol'||body.max_output_tokens!==64000||Object.hasOwn(body,'reasoning')||body.tool_choice!==(index===1?'required':'auto'))throw new Error('Experiment request settings changed');
  const actual=arm==='default'?body:{...body,input:body.input.map((message,i)=>i===0?{...message,content:selected[pass]}:message)};
  if(sha(actual.input[0].content)!==expected[arm==='default'?'A':arm][pass])throw new Error('Wrong final transport prompt');
  if(this?._client&&(this._client.maxRetries!==0||this._client.timeout!==600000))throw new Error('SDK retry/timeout settings changed');
  const supplied=index===2?JSON.parse(body.input.find(m=>m.role==='user').content):null;
  const actualPass=index===1?'generate':supplied.validationIssues?.some(i=>i.severity!=='unknown')?'repair':'review';
  onRequest({arm,pass:actualPass,call:index,promptSha256:sha(actual.input[0].content),actualRequest:JSON.parse(JSON.stringify(actual)),sdk:{maxRetries:this?._client?.maxRetries??null,timeout:this?._client?.timeout??null,hasAbortSignal:options?.signal instanceof AbortSignal}});
  return delegate.call(this,actual,options);
 };
}
function install({arm,onRequest,delegate}){
 const {Responses}=require(path.join(api,'node_modules/openai/resources/responses/responses.js'));
 const original=Responses.prototype.stream;
 Responses.prototype.stream=wrapTransport(delegate??original,{arm,onRequest});
 return ()=>{Responses.prototype.stream=original;};
}
module.exports={root,api,sha,expected,verifyBaseline,loadPrompts,wrapTransport,install};
