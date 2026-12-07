'use strict';
const {api,read,root}=require('./core.cjs');
require(api+'/node_modules/reflect-metadata');
const {ItinerariesService}=require(api+'/dist/modules/itineraries/application/itineraries.service');
const {bindVerification,verificationKey}=require(api+'/dist/modules/itineraries/domain/visit-verification');
const {visitVerification}=require(api+'/dist/modules/ai-planning/application/visit-verification');
async function replaySnapshot(){
 const fixture=read(root+'/apps/api/src/modules/ai-planning/domain/fixtures/visit-verification-b.json');let stored=[];
 const trip={id:'offline-trip',startDate:'2026-11-03',endDate:'2026-11-07',active:true,startPoint:null,endPoint:null};
 const places=structuredClone(fixture.places),placeRepo={find:async()=>places,countBy:async q=>q.id.value.filter(id=>places.some(p=>p.id===id)).length};
 const items={find:async()=>structuredClone(stored).map(v=>({...v,savedPlace:places.find(p=>p.id===v.savedPlaceId)}))};
 const manager={find:items.find,query:async()=>[],update:async()=>{},delete:async(_e,scope)=>{stored=stored.filter(v=>!scope.id.value.includes(v.id));},create:(_e,v)=>({...v,id:v.id??'item-'+v.savedPlaceId}),save:async(_e,v)=>{stored=[...stored.filter(old=>!v.some(next=>next.id===old.id)),...structuredClone(v)];return v;}};
 const dataSource={transaction:async fn=>{const old=structuredClone(stored);try{return await fn(manager);}catch(e){stored=old;throw e;}}};
 const service=()=>new ItinerariesService(items,placeRepo,{findOneBy:async()=>trip},dataSource,{getCurrentUserId:()=> 'offline-user'});
 let index=0;const trusted=new Map(),input=fixture.days.flatMap(d=>d.visits.map((v,position)=>{const i=index++,row={savedPlaceId:places[i].id,date:d.date,position,scheduledTime:v.startTime,durationMinutes:v.durationMinutes,activitySummary:v.description};trusted.set(verificationKey(row),bindVerification(visitVerification(fixture.assessment.resolvedVisits[i],fixture.assessment.issues,'2026-12-02T12:00:00Z'),places[i],row.activitySummary));return row;}));
 const saved=await service().replace(trip.id,input,'ai',[],trusted),reloaded=await service().get(trip.id);
 const snapshots=reloaded.items.map(i=>i.verification),identity=snapshots.filter(v=>v?.identityStatus==='unconfirmed').length,purpose=snapshots.filter(v=>v?.purposeStatus==='unknown').length;
 return{status:'pass',execution:'current service + recorded selected assessment, memory persistence; not full AI pipeline',aiVisits:input.length,snapshotCount:snapshots.filter(Boolean).length,identityUnknown:identity,purposeUnknown:purpose,userInfo:snapshots.filter(v=>v&&(v.identityStatus==='unconfirmed'||v.purposeStatus==='unknown')).length,legacy:snapshots.filter(v=>!v).length,userSelected:snapshots.filter(v=>v?.identityStatus==='user_selected').length,requeryPreserved:JSON.stringify(saved.itinerary.items)===JSON.stringify(reloaded.items),items:reloaded.items};
}
module.exports={replaySnapshot};
