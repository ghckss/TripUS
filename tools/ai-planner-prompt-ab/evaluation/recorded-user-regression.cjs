'use strict';
// Independent checks of captured output, never an SDK/Places/Routes replay.
const {read,quality,inputFromBrief}=require('./core.cjs');
const fixture=read(__dirname+'/recorded-fixtures/taipei-v23-split-course.json');
function evaluateRecordedCase(){
  const input=inputFromBrief(fixture.brief);
  const stages=Object.fromEntries(Object.entries(fixture.plans).map(([phase,plan])=>{
    const evaluation=quality(plan,input,fixture.requirements);
    const visit=plan.days.flatMap((d,i)=>d.visits.map(v=>({...v,day:i+1,date:d.date}))).find(v=>v.placeName.includes('野柳'));
    return [phase,{evaluation,originalRequest:{fixedDay:'not_applicable',exactMinimumStart:'not_applicable'},
      laterFeedback:{requestedDay:{status:visit?.day===fixture.feedback.day?'pass':'fail',actual:visit?.day,expected:fixture.feedback.day},
        rejectedExistingTime:{status:visit?.startTime===fixture.feedback.rejectedExistingStartTime?'fail':'unknown',actual:visit?.startTime},
        replacementStartTime:null},
      physicalValidation:{status:'not_executed',reason:'matching raw provider responses absent; cached coordinates are not route/hour evidence'},
      repairReplay:{status:'not_executed',reason:'v23 Review is not a response to current Repair request'}}];
  }));
  return {id:fixture.id,settings:fixture.settings,stages,externalApiCalls:0,
    finalCache:fixture.finalCache,finalCacheLimitations:fixture.finalCacheLimitations,
    resolution:'failure captured; no new generated schedule or saved user-data change'};
}
if(require.main===module)process.stdout.write(JSON.stringify(evaluateRecordedCase(),null,2)+'\n');
module.exports={fixture,evaluateRecordedCase};
