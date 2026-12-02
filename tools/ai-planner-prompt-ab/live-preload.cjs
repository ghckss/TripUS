'use strict';
// Loaded only in the independently spawned local replay process, never by the API server.
const fs=require('node:fs'),path=require('node:path');
const {api,verifyBaseline,install}=require('./transport.cjs');
if(process.env.TRIPUS_PROMPT_AB_PAID_ACK!=='explicit-local-experiment')throw new Error('Paid experiment acknowledgement missing');
const arm=process.env.TRIPUS_PROMPT_AB_ARM,directory=process.env.TRIPUS_PROMPT_AB_DIRECTORY;
if(!['A','B'].includes(arm)||!directory)throw new Error('Explicit arm and local directory required');
const sourceSha256=verifyBaseline();
if(process.env.OPENAI_MODEL!=='gpt-6.2-sol'||process.env.OPENAI_MAX_RETRIES!=='0'||process.env.OPENAI_TIMEOUT_MS!=='600000'||process.env.OPENAI_MAX_OUTPUT_TOKENS!=='64000')throw new Error('Experiment configuration mismatch');
// Defense in depth: even an accidental future replay regression must not initialize a DB.
const {DataSource}=require(path.join(api,'node_modules/typeorm'));
DataSource.prototype.initialize=async function(){throw new Error('Database forbidden in prompt A/B replay');};
const {tracePlanner}=require(path.join(api,'dist/modules/ai-planning/debug/planner-trace'));
install({arm,onRequest(record){
 fs.writeFileSync(path.join(directory,`${arm}-transport-${record.call}.json`),JSON.stringify({...record,sourceSha256,authority:'actual SDK stream request after experiment substitution; normal adapter request trace is pre-substitution'},null,2),{mode:0o600,flag:'wx'});
 tracePlanner('experiment.transport_request',{...record,sourceSha256});
}});
