'use strict';
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'../..'),api=root+'/apps/api',out=root+'/docs/internal/ai-planner/local-integration-2026-12-02';
require(api+'/node_modules/reflect-metadata');
const {DataSource}=require(api+'/node_modules/typeorm'),{createDataSourceOptions}=require(api+'/dist/database/data-source-options');
const {UserEntity}=require(api+'/dist/modules/users/domain/entities/user.entity'),{TripEntity}=require(api+'/dist/modules/trips/domain/entities/trip.entity'),{SavedPlaceEntity}=require(api+'/dist/modules/places/domain/entities/saved-place.entity'),{ItineraryItemEntity}=require(api+'/dist/modules/itineraries/domain/entities/itinerary-item.entity');
const name='tripus-integration-'+Date.now(),results=[];let ds,child,started=false;
const docker=args=>{const r=cp.spawnSync('docker',args,{encoding:'utf8'});if(r.status)throw Error(r.stderr);return r.stdout.trim();};
const check=async(name,fn)=>{await fn();results.push({name,status:'pass'});console.log('PASS '+name);};
let base,tokenA,tokenB,waiting=false;
async function http(method,url,body,token=tokenA){const response=await fetch(base+url,{method,headers:{'Content-Type':'application/json','Connection':'close',...(token?{Authorization:'Bearer '+token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});const text=await response.text();return{status:response.status,body:text?JSON.parse(text):null};}
async function launch(url){child=cp.fork(__dirname+'/server.cjs',[],{cwd:'/tmp',env:{PATH:process.env.PATH,HOME:process.env.HOME,DATABASE_URL:url},stdio:['ignore','pipe','pipe','ipc']});child.on('message',m=>{if(m.event==='waiting')waiting=true;});child.stdout.on('data',()=>{});child.stderr.on('data',b=>process.stderr.write(b));const ready=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('API startup timeout')),20000);child.once('exit',code=>{clearTimeout(timer);reject(Error('API exited '+code));});child.on('message',m=>{if(m.event==='ready'){clearTimeout(timer);resolve(m);}});});base='http://127.0.0.1:'+ready.port+'/v1';}
async function stop(){if(!child)return;const old=child;child=null;await new Promise(resolve=>{old.once('exit',resolve);old.kill('SIGTERM');});}
async function scenario(value){await new Promise(resolve=>{const listener=m=>{if(m.event==='scenario'){child.off('message',listener);resolve();}};child.on('message',listener);child.send({action:'scenario',value});});}
async function poll(id){for(let i=0;i<100;i++){const r=await http('GET',`/trips/${id}/ai-plans/status`);if(r.body.status!=='running')return r.body;await new Promise(r=>setTimeout(r,40));}throw Error('job timeout');}
(async()=>{try{
 const password=crypto.randomUUID();docker(['run','-d','--rm','--pull=never','--name',name,'--tmpfs','/var/lib/postgresql','-p','127.0.0.1::5432','-e','POSTGRES_PASSWORD='+password,'postgres:18-alpine']);started=true;
 for(let i=0;i<80;i++){if(cp.spawnSync('docker',['exec',name,'pg_isready','-U','postgres'],{stdio:'ignore'}).status===0)break;await new Promise(r=>setTimeout(r,100));}
 const port=docker(['port',name,'5432/tcp']).split(':').at(-1),url=`postgresql://postgres:${password}@127.0.0.1:${port}/postgres`;
 for(let i=0;i<30;i++){try{ds=new DataSource(createDataSourceOptions(url));await ds.initialize();break;}catch(e){if(i===29)throw e;await new Promise(r=>setTimeout(r,150));}}
 await check('empty DB: full migration chain',async()=>{const m=await ds.runMigrations();assert.equal(m.length,19);const col=await ds.query("SELECT data_type,is_nullable FROM information_schema.columns WHERE table_name='itinerary_items' AND column_name='verification'");assert.deepEqual(col,[{data_type:'jsonb',is_nullable:'YES'}]);});
 const schemaDiff=await ds.driver.createSchemaBuilder().log();fs.mkdirSync(out,{recursive:true});fs.writeFileSync(out+'/schema-diff.json',JSON.stringify({synchronizeExecuted:false,pendingQueries:schemaDiff.upQueries.map(q=>q.query),status:schemaDiff.upQueries.length?'requires_review':'pass'},null,2));
 const a='10000000-0000-4000-8000-000000000001',b='10000000-0000-4000-8000-000000000002';
 await ds.getRepository(UserEntity).save([{id:a,email:'a@integration.invalid',displayName:'합성 A',subscriptionTier:'plus'},{id:b,email:'b@integration.invalid',displayName:'합성 B',subscriptionTier:'plus'}]);
 const trip=await ds.getRepository(TripEntity).save({ownerId:a,title:'합성 기존 여행',destination:'대만',timezone:'Asia/Taipei',startDate:'2027-01-03',endDate:'2027-01-03',active:true});
 const place=await ds.getRepository(SavedPlaceEntity).save({tripId:trip.id,name:'合成公園',tag:'attraction',preference:'must_visit',latitude:25,longitude:121,address:'synthetic only'});
 const old=await ds.getRepository(ItineraryItemEntity).save({tripId:trip.id,savedPlaceId:place.id,date:'2027-01-03',position:0,source:'ai',scheduledTime:'09:00',durationMinutes:60,activitySummary:'legacy',review:'기존 후기'});
 await check('verification down/up preserves legacy rows and review',async()=>{await ds.undoLastMigration();const before=await ds.query('SELECT id,review FROM itinerary_items WHERE id=$1',[old.id]);assert.equal(before[0].review,'기존 후기');assert.equal((await ds.runMigrations()).length,1);assert.equal((await ds.getRepository(ItineraryItemEntity).findOneByOrFail({id:old.id})).verification,null);});
 const jwt=require(api+'/node_modules/jsonwebtoken'),secret='tripus-local-integration-secret-not-production';tokenA=jwt.sign({},secret,{subject:a,issuer:'tripus-api',audience:'tripus-mobile',expiresIn:'1h'});tokenB=jwt.sign({},secret,{subject:b,issuer:'tripus-api',audience:'tripus-mobile',expiresIn:'1h'});
 await launch(url);
 await check('real app startup / JWT required / ownership',async()=>{assert.equal((await http('GET',`/trips/${trip.id}/itinerary`,undefined,null)).status,401);assert.equal((await http('GET',`/trips/${trip.id}/itinerary`)).status,200);assert.equal((await http('GET',`/trips/${trip.id}/itinerary`,undefined,tokenB)).status,404);assert.equal((await http('POST',`/trips/${trip.id}/ai-plans`,{},tokenB)).status,404);assert.equal((await http('POST',`/trips/${trip.id}/ai-plans/days/2027-01-03`,{},tokenB)).status,404);});
 const row={savedPlaceId:place.id,date:'2027-01-03',position:0,scheduledTime:'09:15',durationMinutes:60,activitySummary:'산책'};
 await check('public snapshot injection rejected',async()=>assert.equal((await http('PUT',`/trips/${trip.id}/itinerary`,{items:[{...row,verification:{identityStatus:'confirmed'}}]})).status,400));
 await check('HTTP edit and legacy null response',async()=>{const r=await http('PUT',`/trips/${trip.id}/itinerary`,{items:[row]});assert.equal(r.status,200);assert.equal(r.body.itinerary.items[0].verification,null);});
 await check('HTTP asynchronous AI generation persists via ORM',async()=>{await ds.getRepository(TripEntity).update(trip.id,{startPoint:{name:'합성 시작',time:'09:00'},endPoint:{name:'합성 종료',time:'11:00'}});assert.equal((await http('POST',`/trips/${trip.id}/ai-plans`,{})).status,202);const state=await poll(trip.id);assert.equal(state.status,'generated',JSON.stringify(state));});
 const saved=await http('GET',`/trips/${trip.id}/itinerary`);
 await check('new API process re-reads actual persisted snapshots',async()=>{await stop();await launch(url);assert.deepEqual((await http('GET',`/trips/${trip.id}/itinerary`)).body,saved.body);assert(!JSON.stringify(saved.body).includes('subjectHash'));});
 await check('provider failure preserves existing itinerary',async()=>{await scenario('failure');assert.equal((await http('POST',`/trips/${trip.id}/ai-plans`,{})).status,202);assert.equal((await poll(trip.id)).status,'unavailable');assert.deepEqual((await http('GET',`/trips/${trip.id}/itinerary`)).body,saved.body);});
 await check('invalid response preserves existing itinerary',async()=>{await scenario('invalid');await http('POST',`/trips/${trip.id}/ai-plans`,{});assert.equal((await poll(trip.id)).status,'unavailable');assert.deepEqual((await http('GET',`/trips/${trip.id}/itinerary`)).body,saved.body);});
 const otherTrip=await ds.getRepository(TripEntity).save({ownerId:b,title:'B private trip',destination:'대만',timezone:'Asia/Taipei',startDate:'2027-01-03',endDate:'2027-01-03',active:true});
 const otherPlace=await ds.getRepository(SavedPlaceEntity).save({tripId:otherTrip.id,name:'B private park',tag:'attraction',preference:'must_visit',latitude:25,longitude:121});
 await check('foreign SavedPlace reference cannot overwrite itinerary',async()=>{const before=(await http('GET',`/trips/${trip.id}/itinerary`)).body;const result=await http('PUT',`/trips/${trip.id}/itinerary`,{items:[{...row,savedPlaceId:otherPlace.id}]});assert.notEqual(result.body.status,'updated');assert.deepEqual((await http('GET',`/trips/${trip.id}/itinerary`)).body,before);});
 const fixture=JSON.parse(fs.readFileSync(root+'/apps/api/src/modules/ai-planning/domain/fixtures/visit-verification-b.json','utf8'));
 const btrip=await ds.getRepository(TripEntity).save({ownerId:a,title:'Recorded B storage contract',destination:'대만',timezone:'Asia/Taipei',startDate:'2026-11-03',endDate:'2026-11-07',active:true});
 const recordedPlaces=fixture.places.map(p=>({...p,tripId:btrip.id,preference:'if_time_allows'}));await ds.getRepository(SavedPlaceEntity).save(recordedPlaces);
 const {ItinerariesService}=require(api+'/dist/modules/itineraries/application/itineraries.service'),{bindVerification,verificationKey}=require(api+'/dist/modules/itineraries/domain/visit-verification'),{visitVerification}=require(api+'/dist/modules/ai-planning/application/visit-verification');
 const service=new ItinerariesService(ds.getRepository(ItineraryItemEntity),ds.getRepository(SavedPlaceEntity),ds.getRepository(TripEntity),ds,{getCurrentUserId:()=>a});
 let index=0;const map=new Map(),brows=fixture.days.flatMap(d=>d.visits.map((v,position)=>{const i=index++,r={savedPlaceId:recordedPlaces[i].id,date:d.date,position,scheduledTime:v.startTime,durationMinutes:v.durationMinutes,activitySummary:v.description};map.set(verificationKey(r),bindVerification(visitVerification(fixture.assessment.resolvedVisits[i],fixture.assessment.issues,'2026-12-02T12:00:00Z'),recordedPlaces[i],r.activitySummary));return r;}));
 await check('B selected storage contract actual ORM -> HTTP 20/13/15',async()=>{await service.replace(btrip.id,brows,'ai',[],map);const r=await http('GET',`/trips/${btrip.id}/itinerary`);assert.equal(r.body.items.length,20);assert.equal(r.body.items.filter(i=>i.verification).length,20);assert.equal(r.body.items.filter(i=>i.verification.identityStatus==='unconfirmed').length,13);assert.equal(r.body.items.filter(i=>i.verification.identityStatus==='unconfirmed'||i.verification.purposeStatus==='unknown').length,15);const before=r.body;await stop();await launch(url);assert.deepEqual((await http('GET',`/trips/${btrip.id}/itinerary`)).body,before);});
 await check('actual TypeORM replace and replaceDay roll back snapshot writes on DB failure',async()=>{
  const before=await ds.query('SELECT * FROM itinerary_items WHERE trip_id=$1 ORDER BY id',[btrip.id]);
  await ds.query("CREATE FUNCTION reject_test_item() RETURNS trigger AS $$ BEGIN IF NEW.activity_summary = 'injected-storage-fault' THEN RAISE EXCEPTION 'synthetic storage failure'; END IF; RETURN NEW; END; $$ LANGUAGE plpgsql");
  await ds.query('CREATE TRIGGER reject_test_item BEFORE INSERT ON itinerary_items FOR EACH ROW EXECUTE FUNCTION reject_test_item()');
  try{for(const operation of ['replace','replaceDay']){const incoming=brows.slice(0,2).map((r,i)=>({...r,activitySummary:i?'injected-storage-fault':r.activitySummary}));await assert.rejects(operation==='replace'?service.replace(btrip.id,incoming,'ai',[],map):service.replaceDay(btrip.id,brows[0].date,incoming,'ai',[],map),/synthetic storage failure/);assert.deepEqual(await ds.query('SELECT * FROM itinerary_items WHERE trip_id=$1 ORDER BY id',[btrip.id]),before);}}
  finally{await ds.query('DROP TRIGGER reject_test_item ON itinerary_items');await ds.query('DROP FUNCTION reject_test_item()');}
 });
 const {itineraryFingerprint,plannerSourceFingerprint}=require(api+'/dist/modules/itineraries/domain/itinerary-fingerprint');
 const toRows=items=>items.filter(i=>!i.boundaryType).map(i=>({savedPlaceId:i.savedPlaceId,date:i.date,position:i.position,scheduledTime:i.scheduledTime,durationMinutes:i.durationMinutes,activitySummary:i.activitySummary,locked:i.locked}));
 async function precondition(date){const current=await service.get(btrip.id),t=await ds.getRepository(TripEntity).findOneByOrFail({id:btrip.id}),p=await ds.getRepository(SavedPlaceEntity).findBy({tripId:btrip.id});const ids=current.items.filter(i=>!date||i.date===date).map(i=>i.savedPlaceId);return{itinerary:itineraryFingerprint(current.items,date),sources:plannerSourceFingerprint(t,p,ids,!date,date),placeIds:ids,includeNewUserPlaces:!date};}
 await check('day replacement permits independent date edit and preserves it',async()=>{
  const target=brows[0].date,expected=await precondition(target),initial=toRows((await service.get(btrip.id)).items);
  const other=initial.find(r=>r.date!==target);other.activitySummary='other day user edit';await http('PUT',`/trips/${btrip.id}/itinerary`,{items:initial});
  const result=await service.replaceDay(btrip.id,target,initial.filter(r=>r.date===target),'ai',undefined,undefined,expected);assert.equal(result.status,'updated');assert((await service.get(btrip.id)).items.some(i=>i.activitySummary==='other day user edit'));
 });
 await check('day replacement rejects same-day edit or moving a visit away',async()=>{
  const target=brows[0].date,expected=await precondition(target),initial=toRows((await service.get(btrip.id)).items);
  initial[0].activitySummary='same day edit';await http('PUT',`/trips/${btrip.id}/itinerary`,{items:initial});
  assert.equal((await service.replaceDay(btrip.id,target,initial.filter(r=>r.date===target),'ai',undefined,undefined,expected)).status,'conflict');
  const movedExpected=await precondition(target);initial[0].date='2026-11-07';initial[0].position=10;await http('PUT',`/trips/${btrip.id}/itinerary`,{items:initial});
  assert.equal((await service.replaceDay(btrip.id,target,initial.filter(r=>r.date===target),'ai',undefined,undefined,movedExpected)).status,'conflict');
 });
 await check('changed trip boundary or saved input place produces conflict',async()=>{
  for(const kind of ['trip','place']){const expected=await precondition(),initial=toRows((await service.get(btrip.id)).items);if(kind==='trip')await ds.getRepository(TripEntity).update(btrip.id,{title:'changed during generation'});else await ds.getRepository(SavedPlaceEntity).update(recordedPlaces[0].id,{name:'changed saved input'});assert.equal((await service.replace(btrip.id,initial,'ai',undefined,undefined,expected)).status,'conflict');}
 });
 await check('parent row lock serializes a writer arriving between check and commit',async()=>{
  const expected=await precondition(),initial=toRows((await service.get(btrip.id)).items);let held,release;const locked=new Promise(r=>held=r),barrier=new Promise(r=>release=r);
  const guarded={transaction:fn=>ds.transaction(async manager=>{const query=manager.query.bind(manager);manager.query=async(sql,...args)=>{const result=await query(sql,...args);if(sql.includes('FROM trips')&&sql.includes('FOR UPDATE')){held();await barrier;}return result;};return fn(manager);})};
  const ai=new ItinerariesService(ds.getRepository(ItineraryItemEntity),ds.getRepository(SavedPlaceEntity),ds.getRepository(TripEntity),guarded,{getCurrentUserId:()=>a});
  const write=ai.replace(btrip.id,initial,'ai',undefined,undefined,expected);await locked;
  const edited=initial.map((r,i)=>i===0?{...r,activitySummary:'edit serialized after AI'}:r);const manual=http('PUT',`/trips/${btrip.id}/itinerary`,{items:edited});
  let waitingOnLock=false;for(let i=0;i<100;i++){const active=await ds.query("SELECT count(*)::int AS count FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE '%FROM trips%'");if(active[0].count>0){waitingOnLock=true;break;}await new Promise(r=>setTimeout(r,10));}
  release();assert.equal((await write).status,'updated');assert.equal((await manual).body.status,'updated');assert(waitingOnLock,'actual PostgreSQL lock wait observed');assert((await service.get(btrip.id)).items.some(i=>i.activitySummary==='edit serialized after AI'));
 });
 await scenario('delay');
 await check('duplicate async requests share one generation',async()=>{const first=await http('POST',`/trips/${trip.id}/ai-plans`,{}),second=await http('POST',`/trips/${trip.id}/ai-plans`,{});assert.equal(first.body.generationId,second.body.generationId);child.send({action:'release'});assert.equal((await poll(trip.id)).status,'generated');});
 await stop();await launch(url);await scenario('delay');waiting=false;
 await check('concurrent manual edit is not silently overwritten',async()=>{
  await http('POST',`/trips/${trip.id}/ai-plans`,{});
  for(let i=0;i<100&&!waiting;i++)await new Promise(r=>setTimeout(r,20));assert(waiting,'mock generation entered controlled wait');
  const edited=await http('PUT',`/trips/${trip.id}/itinerary`,{items:[{...row,scheduledTime:'10:00',durationMinutes:30,activitySummary:'concurrent user edit'}]});assert.equal(edited.body.status,'updated');
  child.send({action:'release'});const state=await poll(trip.id);const after=(await http('GET',`/trips/${trip.id}/itinerary`)).body;
  fs.mkdirSync(out,{recursive:true});fs.writeFileSync(out+'/concurrent-edit-after-fix.json',JSON.stringify({before:edited.body.itinerary,after,jobState:state,syntheticOnly:true},null,2));
  assert(after.items.some(i=>i.activitySummary==='concurrent user edit'),'successful manual edit lost after generation completed');assert.equal(state.status,'conflict');
 });
 await check('generation can restart normally after conflict',async()=>{await scenario('normal');await http('POST',`/trips/${trip.id}/ai-plans`,{});assert.equal((await poll(trip.id)).status,'generated');});
 await check('API restart retains running job and stale-job reclaim resumes it',async()=>{
  await scenario('delay');waiting=false;const accepted=await http('POST',`/trips/${trip.id}/ai-plans`,{});for(let i=0;i<100&&!waiting;i++)await new Promise(r=>setTimeout(r,10));assert(waiting);
  const before=(await http('GET',`/trips/${trip.id}/itinerary`)).body;await stop();await launch(url);assert.deepEqual((await http('GET',`/trips/${trip.id}/itinerary`)).body,before);
  assert.equal((await http('GET',`/trips/${trip.id}/ai-plans/status`)).body.status,'running');
  await ds.query("UPDATE ai_plan_generations SET started_at = now() - interval '16 minutes' WHERE id = $1",[accepted.body.generationId]);
  assert.equal((await poll(trip.id)).status,'generated');
 });
 }catch(e){results.push({name:'integration failure',status:'fail',error:e.stack});console.error(e.stack);process.exitCode=1;}finally{await stop();if(ds?.isInitialized)await ds.destroy();if(started)docker(['stop',name]);fs.mkdirSync(out,{recursive:true});fs.writeFileSync(out+'/results.json',JSON.stringify({tests:results.length,results,externalPaidApiCalls:0,productionDbUsed:false,temporaryContainerRemoved:true,realPostgres:true,synchronize:false},null,2));}})();
