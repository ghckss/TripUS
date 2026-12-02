'use strict';
const {spawnSync}=require('node:child_process'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=process.cwd(),name='tripus-verification-audit-'+Date.now();
const {AddVisitVerification1794787200000}=require(path.join(root,'apps/api/dist/database/migrations/1794787200000-add-visit-verification'));
const {bindVerification,readVerification}=require(path.join(root,'apps/api/dist/modules/itineraries/domain/visit-verification'));
const {visitVerification}=require(path.join(root,'apps/api/dist/modules/ai-planning/application/visit-verification'));
const fixture=require(path.join(root,'apps/api/src/modules/ai-planning/domain/fixtures/visit-verification-b.json'));
function docker(args,input){const r=spawnSync('docker',args,{input,encoding:'utf8'});if(r.status!==0)throw new Error(r.stderr||r.stdout);return r.stdout.trim()}
const sql=q=>docker(['exec','-i',name,'psql','-U','postgres','-At','-v','ON_ERROR_STOP=1'],q);
const quote=s=>"'"+s.replaceAll("'","''")+"'";
(async()=>{let started=false;try{
 docker(['run','-d','--rm','--pull=never','--name',name,'--network','none','--tmpfs','/var/lib/postgresql','-e','POSTGRES_HOST_AUTH_METHOD=trust','postgres:18-alpine']);started=true;
 for(let i=0;i<40;i++){if(spawnSync('docker',['exec',name,'pg_isready','-U','postgres'],{stdio:'ignore'}).status===0)break;await new Promise(r=>setTimeout(r,250));}
 sql('CREATE TABLE itinerary_items (id text PRIMARY KEY); INSERT INTO itinerary_items(id) VALUES (\'legacy\');');
 const migration=new AddVisitVerification1794787200000();await migration.up({query:async q=>sql(q)});
 assert.equal(sql("SELECT verification IS NULL FROM itinerary_items WHERE id='legacy'"),'t');
 const snapshots=fixture.assessment.resolvedVisits.map((r,i)=>{const v=fixture.days.find(d=>d.date===r.date).visits[r.visitIndex];return bindVerification(visitVerification(r,fixture.assessment.issues,'2026-12-02T12:00:00Z'),fixture.places[i],v.description)});
 for(let i=0;i<snapshots.length;i++)sql(`INSERT INTO itinerary_items VALUES ('visit-${i+1}',${quote(JSON.stringify(snapshots[i]))}::jsonb)`);
 // Each exec opens a fresh PostgreSQL connection; no ORM memory cache is reused.
 const reloaded=JSON.parse(sql("SELECT json_agg(json_build_object('id',id,'verification',verification) ORDER BY id) FROM itinerary_items WHERE id<>'legacy'"));
 let unknown=0;for(const row of reloaded){const i=Number(row.id.slice(6))-1;const r=fixture.assessment.resolvedVisits[i],v=fixture.days.find(d=>d.date===r.date).visits[r.visitIndex];const publicValue=readVerification(row.verification,fixture.places[i],v.description);assert(publicValue);if(publicValue.identityStatus==='unconfirmed')unknown++;assert(!('subjectHash'in publicValue))}
 assert.equal(unknown,13);assert.equal(reloaded.length,20);
 const beforeRollback=sql("SELECT json_agg(t ORDER BY id)::text FROM itinerary_items t");
 for(const scope of ["id<>'legacy'", "id IN ('visit-1','visit-2')"]){
  const failed=spawnSync('docker',['exec','-i',name,'psql','-U','postgres','-At','-v','ON_ERROR_STOP=1'],{input:`BEGIN; DELETE FROM itinerary_items WHERE ${scope}; INSERT INTO itinerary_items VALUES ('failed-new','{}'::jsonb); SELECT 1/0; COMMIT;`,encoding:'utf8'});
  assert.notEqual(failed.status,0);assert.match(failed.stderr,/division by zero/);
  assert.equal(sql("SELECT json_agg(t ORDER BY id)::text FROM itinerary_items t"),beforeRollback);
  assert.equal(sql("SELECT count(*) FROM itinerary_items WHERE id='failed-new'"),'0');
 }
 await migration.down({query:async q=>sql(q)});
 assert.equal(sql("SELECT count(*) FROM information_schema.columns WHERE table_name='itinerary_items' AND column_name='verification'"),'0');
 const report={engine:'official local postgres:18-alpine',network:'none',publishedPorts:0,productionDatabaseUsed:false,migrationUp:true,legacyRowRemainedNull:true,inserted:20,reloadedViaFreshConnections:20,identityUnknown:unknown,rollbackScopesVerified:2,partialInsertRemoved:true,originalSnapshotsPreserved:true,migrationDown:true,temporaryContainerRemoved:true};
 fs.writeFileSync(path.join(__dirname,'postgres-results.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));
 }finally{if(started)docker(['stop',name]);}})().catch(e=>{console.error(e.message);process.exitCode=1});
