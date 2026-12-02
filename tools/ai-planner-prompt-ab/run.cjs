'use strict';
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),crypto=require('node:crypto');
const {root,api,verifyBaseline,sha}=require('./transport.cjs');
function main(){
 const args=process.argv.slice(2),arm=args.find(a=>a.startsWith('--arm='))?.slice(6);
 if(!['A','B'].includes(arm))throw new Error('Usage: node tools/ai-planner-prompt-ab/run.cjs --arm=A|B [--live --ack-paid]');
 verifyBaseline();
 const directory=path.join(api,'.data/prompt-ab',`${new Date().toISOString().replace(/[:.]/g,'-')}-${arm}-${crypto.randomUUID()}`);
 fs.mkdirSync(directory,{recursive:true,mode:0o700});
 if(!args.includes('--live')){
  const result=cp.spawnSync(process.execPath,[path.join(__dirname,'mock-run.cjs'),arm,directory],{cwd:root,encoding:'utf8'});
  process.stdout.write(result.stdout??'');process.stderr.write(result.stderr??'');process.exitCode=result.status??1;return;
 }
 if(!args.includes('--ack-paid'))throw new Error('No paid calls: --ack-paid is required after separate approval');
 const input=path.join(root,'docs/internal/ai-planner/model-comparison-2026-12-02/inputs/taipei-original.json');
 const inputSha256=sha(fs.readFileSync(input));
 fs.writeFileSync(path.join(directory,'experiment.json'),JSON.stringify({arm,mode:'paid_live_separate_process',inputSha256,model:'gpt-6.2-sol',reasoning:'omitted',maxCalls:2,timeoutMs:600000,maxOutputTokens:64000,maxRetries:0,persistence:'independent_in_memory',database:'forbidden',sourceSha256:verifyBaseline()},null,2),{mode:0o600});
 // All overrides exist only in this child; .env and the parent/server environment are untouched.
 const env={...process.env,OPENAI_MODEL:'gpt-6.2-sol',OPENAI_MAX_RETRIES:'0',OPENAI_TIMEOUT_MS:'600000',OPENAI_MAX_OUTPUT_TOKENS:'64000',DATABASE_URL:'',TRIPUS_PROMPT_AB_PAID_ACK:'explicit-local-experiment',TRIPUS_PROMPT_AB_ARM:arm,TRIPUS_PROMPT_AB_DIRECTORY:directory,AI_PLANNER_DEBUG_DIRECTORY:path.join(directory,'traces')};
 const out=fs.openSync(path.join(directory,'run.log'),'wx',0o600);
 const result=cp.spawnSync(process.execPath,['--env-file='+path.join(api,'.env'),'--require',path.join(__dirname,'live-preload.cjs'),path.join(api,'dist/scripts/replay-ai-planner.js'),input],{cwd:api,env,stdio:['ignore',out,out],timeout:660000});
 fs.closeSync(out);verifyBaseline();
 fs.writeFileSync(path.join(directory,'exit.json'),JSON.stringify({exitCode:result.status,signal:result.signal,error:result.error?.code??null,sourceUnchanged:true}),{mode:0o600});
 console.log(JSON.stringify({event:'experiment.completed',arm,directory,exitCode:result.status}));process.exitCode=result.status??1;
}
try{main();}catch(error){console.error(error.message);process.exitCode=1;}
