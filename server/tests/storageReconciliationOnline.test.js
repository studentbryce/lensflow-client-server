import test from 'node:test';
import assert from 'node:assert/strict';
import {createReconciliationRepository,runStorageReconciliation} from '../src/storage/storageReconciliationWorker.js';
const pid='11111111-1111-4111-8111-111111111111',id='22222222-2222-4222-8222-222222222222',token='33333333-3333-4333-8333-333333333333';
const now=()=>1700000000000;
const job=(kind,registered=true)=>({kind,target_id:id,photographer_id:pid,token,lease_until:new Date(now()+300000).toISOString(),objects:[{bucket:'lensflow-v2-private-media',key:pid+(kind==='draft'?'/drafts/hero/'+id+'.webp':'/staging/website/'+id),size:registered?100:null,etag:registered?'abc':null}]});
function fixture(value){
 let pending=value,exists=true;
 const events=[];
 return {events,run:()=>runStorageReconciliation({
  photographerId:pid,mode:'online',now,
  repository:{claim:async()=>{const x=pending;pending=null;return x;},finish:async(_pid,_job,error)=>{events.push(['finish',error]);return {state:error?'retry':'completed'};}},
  provider:{head:async()=>{events.push(['head']);return exists?{size:100,etag:'abc'}:null;},remove:async()=>{events.push(['remove']);exists=false;}}
 })};
}
test('online worker accepts a registered immutable draft',async()=>{
 const f=fixture(job('draft'));assert.equal((await f.run()).completed,1);assert.deepEqual(f.events,[['head'],['remove'],['head'],['finish',null]]);
});
test('online worker refuses an unfinished staging job without provider access',async()=>{
 const f=fixture(job('website_stage',false));assert.equal((await f.run()).retry,1);assert.deepEqual(f.events,[['finish','INVALID_JOB']]);
});
test('online worker refuses an unregistered draft without provider access',async()=>{
 const f=fixture(job('draft',false));assert.equal((await f.run()).retry,1);assert.deepEqual(f.events,[['finish','INVALID_JOB']]);
});
test('repository passes explicit online mode on all operations',async()=>{
 const calls=[];const repository=createReconciliationRepository(async(sql,params)=>{calls.push({sql,params});return {rows:[{result:null}]};},{mode:'online'});
 await repository.claim(pid);await repository.finish(pid,job('draft'),'DELETE_UNVERIFIED');await repository.status(pid);
 assert.deepEqual(calls.map(c=>c.params),[[pid,'online'],[pid,'draft',id,token,'DELETE_UNVERIFIED','online'],[pid,'online']]);
 assert.throws(()=>createReconciliationRepository(()=>{},{mode:'unknown'}),/INVALID_JOB/);
});

test('online website staging cleanup requires explicit exact-key claim',async()=>{
 const j=job('website_stage',false);j.stage_recheck=false;
 const f=fixture(j);assert.equal((await f.run()).completed,1);assert.deepEqual(f.events,[['head'],['remove'],['head'],['finish',null]]);
});
test('late arriving terminal gallery stage is removed with same exact-key contract',async()=>{
 const j=job('gallery_stage',false);j.stage_recheck=true;j.objects[0].key=pid+'/staging/'+id;
 const f=fixture(j);assert.equal((await f.run()).completed,1);assert.deepEqual(f.events,[['head'],['remove'],['head'],['finish',null]]);
});
test('online staging cannot include a canonical original or additional preview',async()=>{
 const j=job('gallery_stage',false);j.stage_recheck=false;j.objects[0].key=pid+'/'+id+'/original.png';
 const f=fixture(j);assert.equal((await f.run()).retry,1);assert.deepEqual(f.events,[['finish','INVALID_JOB']]);
 const multi=job('gallery_stage',false);multi.stage_recheck=false;multi.objects[0].key=pid+'/staging/'+id;multi.objects.push({...multi.objects[0],key:pid+'/'+id+'/previews/'+id+'.webp'});
 const g=fixture(multi);assert.equal((await g.run()).retry,1);assert.deepEqual(g.events,[['finish','INVALID_JOB']]);
});
