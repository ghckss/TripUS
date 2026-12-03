'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path');
const {quality,inputFromBrief,api}=require('./core.cjs');
const {fixture,evaluateRecordedCase}=require('./recorded-user-regression.cjs');
test('captured Generate and Review pass structure but violate the same-day request',()=>{
  for(const stage of Object.values(evaluateRecordedCase().stages)){
    assert.equal(stage.evaluation.structure.status,'pass');
    assert.equal(stage.evaluation.sameDay.status,'fail');
    assert.equal(stage.evaluation.natureAndRelaxation.status,'unknown');
    assert.equal(stage.originalRequest.fixedDay,'not_applicable');
    assert.equal(stage.originalRequest.exactMinimumStart,'not_applicable');
  }
});
test('later feedback rejects day four and the existing 08:00 without inventing a replacement time',()=>{
  for(const stage of Object.values(evaluateRecordedCase().stages)){
    assert.deepEqual(stage.laterFeedback.requestedDay,{status:'fail',actual:4,expected:3});
    assert.deepEqual(stage.laterFeedback.rejectedExistingTime,{status:'fail',actual:'08:00'});
    assert.equal(stage.laterFeedback.replacementStartTime,null);
  }
});
test('same-day evaluator accepts a synthetic regrouping without assigning an unrequested date',()=>{
  const plan=structuredClone(fixture.plans.generate);
  const yehliu=plan.days[3].visits.shift();plan.days[2].visits.push(yehliu);
  const result=quality(plan,inputFromBrief(fixture.brief),fixture.requirements);
  assert.equal(result.sameDay.status,'pass');
  // This deliberately overlapping mutation only tests the semantic evaluator, not feasibility.
  assert.equal(result.structure.status,'fail');
});
test('08:00 opening is legal under an explicitly synthetic regular-hours response',()=>{
  const {openingHoursIssue}=require(path.join(api,'dist/modules/ai-planning/domain/plan-validation'));
  const synthetic={regularOpeningHours:{periods:[{open:{day:5,hour:8,minute:0},close:{day:5,hour:17,minute:0}}]}};
  assert.equal(openingHoursIssue('2026-11-06','08:00',120,synthetic),null);
  assert.equal(openingHoursIssue('2026-11-06','07:59',120,synthetic).issue,'OUTSIDE_OPENING_HOURS');
});
test('explicit early-visit intent is valid in a separate synthetic scenario',()=>{
  const input=inputFromBrief(fixture.brief);input.additionalRequests='4일차 예류는 08:00 개장에 맞춰 방문하고 싶어요.';
  const result=quality(fixture.plans.generate,input,{fixed:[{name:'野柳地質公園 (Yehliu Geopark)',date:'2026-11-06',time:'08:00'}]});
  assert.equal(result.fixed.status,'pass');assert.equal(result.sameDay.status,'not_applicable');
  assert.equal(result.natureAndRelaxation.status,'unknown');
});
test('missing physical evidence and cached mealType are never promoted into successful validation',()=>{
  const report=evaluateRecordedCase();assert.equal(report.externalApiCalls,0);
  for(const stage of Object.values(report.stages)){
    assert.equal(stage.physicalValidation.status,'not_executed');assert.equal(stage.repairReplay.status,'not_executed');
    assert.equal(stage.evaluation.mealSuitability.status,'unknown');
  }
  for(const day of fixture.finalCache.days)for(const visit of day.visits)assert.equal(Object.hasOwn(visit,'mealType'),false);
  const text=JSON.stringify(fixture);assert(!/[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/i.test(text));
});
