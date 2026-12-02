// Offline contract check, not an AI test or a full physical itinerary validation.
const fs=require('fs'),path=require('path');
const root=process.cwd();const {interpretCorrection}=require(root+'/apps/api/dist/modules/ai-planning/domain/plan-correction');
const date='2027-04-06',visit={savedPlaceId:null,placeName:'Alpha Museum',regionName:'City',startTime:'10:00',durationMinutes:60,mealType:null,description:'관광'};
const input={additionalRequests:'오후에는 Beta Museum을 방문하고 싶어요',places:[]};
const draft={days:[{date,visits:[visit,{...visit,placeName:'Gamma Park',startTime:'12:00'}]}]};
const resolvedVisits=draft.days[0].visits.map((v,visitIndex)=>({date,visitIndex,visitId:'v'+visitIndex,place:{googlePlaceId:'poi'+visitIndex,name:v.placeName}}));
const base=()=>draft.days[0].visits.map((v,i)=>({...v,sourceVisitId:'v'+i,placeAction:'preserve',requestEvidence:null}));
const cases=[
 ['unrelated_time',[],v=>v[0].startTime='10:01',['UNRELATED_VISIT_CHANGED']],
 ['route_origin_time',[{date,visitIndex:1,issue:'INSUFFICIENT_TRAVEL_TIME',severity:'error'}],v=>v[0].startTime='09:00',[]],
 ['route_only_replace',[{date,visitIndex:0,issue:'INSUFFICIENT_TRAVEL_TIME',severity:'error'}],v=>{v[0].placeAction='replace';v[0].placeName='Beta Museum'},['UNJUSTIFIED_PLACE_REPLACEMENT']],
 ['identity_review_replace',[{date,visitIndex:0,issue:'PLACE_IDENTITY_REQUIRES_REVIEW',severity:'review'}],v=>{v[0].placeAction='replace';v[0].placeName='Beta Museum'},['UNJUSTIFIED_PLACE_REPLACEMENT']],
 ['opening_error_replace',[{date,visitIndex:0,issue:'OUTSIDE_OPENING_HOURS',severity:'error'}],v=>{v[0].placeAction='replace';v[0].placeName='Beta Museum'},[]],
 ['quoted_request_replace',[],v=>{v[0].placeAction='replace';v[0].placeName='Beta Museum';v[0].requestEvidence='Beta Museum'},[]],
 ['fixed_duration',[{date,visitIndex:0,issue:'OUTSIDE_OPENING_HOURS',severity:'error'}],v=>v[0].durationMinutes=45,['FIXED_VISIT_CHANGED']],
 ['normal_deletion',[],v=>v.pop(),['UNRELATED_VISIT_REMOVED']],
];
const result=cases.map(([name,issues,edit,expected])=>{const source=structuredClone(draft);if(name==='fixed_duration')source.days[0].visits[0].description='14:00 고정 방문';const visits=base();edit(visits);const got=interpretCorrection({days:[{date,visits}]},source,{issues,resolvedVisits},input).issues.map(i=>i.issue);const passed=JSON.stringify([...got].sort())===JSON.stringify([...expected].sort());return{name,expected,actual:got,passed};});
fs.writeFileSync(path.join(__dirname,'gate-check-results.json'),JSON.stringify({scope:'mock current correction gate only; no physical validation, network, DB or AI',checks:result},null,2));if(result.some(r=>!r.passed))throw new Error('Gate contract mismatch');console.log(result.length+' gate contract cases passed');
