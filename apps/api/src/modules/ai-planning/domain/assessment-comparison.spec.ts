import { expect, it } from 'vitest';
import { compareAssessments } from './assessment-comparison';
import type { PlanAssessment } from './plan-validation';
const date='2026-11-05';
const r=(id:string)=>({date,visitIndex:0,visitId:'one',place:{googlePlaceId:id,name:id,latitude:25,longitude:121,address:null,primaryType:null}});
const before:PlanAssessment={resolvedVisits:[r('restaurant')],issues:[{issue:'OUTSIDE_OPENING_HOURS',severity:'error',date,visitIndex:0}]};
it('does not count a restaurant replaced by a park as a resolved opening error',()=>{
 expect(compareAssessments(before,{resolvedVisits:[r('park')],issues:[]}).original[0]!.status).toBe('evidence_changed');
});
it('distinguishes verified repair, persistent error, and missing hours',()=>{
 expect(compareAssessments(before,{resolvedVisits:[r('restaurant')],issues:[]}).original[0]!.status).toBe('resolved');
 expect(compareAssessments(before,before).original[0]!.status).toBe('persistent');
 expect(compareAssessments(before,{resolvedVisits:[r('restaurant')],issues:[{date,visitIndex:0,issue:'OPENING_HOURS_UNKNOWN',severity:'unknown'}]}).original[0]!.status).toBe('unverified');
});
it('does not report an old route fixed when its origin POI changes',()=>{
 const b:PlanAssessment={resolvedVisits:[r('destination')],issues:[{date,visitIndex:0,issue:'INSUFFICIENT_TRAVEL_TIME',severity:'error',evidence:{origin:{googlePlaceId:'old'},destination:{googlePlaceId:'destination'}}}]};
 const after:PlanAssessment={resolvedVisits:[r('destination')],issues:[],routeLegs:[{date,visitIndex:0,durationMinutes:10,originGooglePlaceId:'new',destinationGooglePlaceId:'destination'}]};
 expect(compareAssessments(b,after).original[0]!.status).toBe('evidence_changed');
});
it.each(['not_executed','failed','interrupted'] as const)('keeps prior errors unverified when the next assessment is %s',(status)=>{
 const compared=compareAssessments(before,{resolvedVisits:[],issues:[],execution:{status,reason:'correction_gate_failed'}});
 expect(compared).toMatchObject({comparisonStatus:status,newErrorsKnown:false,original:[{status:'unverified'}],newErrors:[]});
});
it('does not report a rejected route origin as a verified repair',()=>{
 const b:PlanAssessment={resolvedVisits:[r('old')],issues:[{date,visitIndex:0,issue:'INSUFFICIENT_TRAVEL_TIME',severity:'error'}]};
 expect(compareAssessments(b,{resolvedVisits:[{...r('old'),place:null}],issues:[]}).original[0]!.status).toBe('evidence_changed');
});
