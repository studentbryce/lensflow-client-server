import test from 'node:test';
import assert from 'node:assert/strict';
import {runStorageReconciliation} from '../src/storage/storageReconciliationWorker.js';
const pid='11111111-1111-4111-8111-111111111111',id='22222222-2222-4222-8222-222222222222',token='33333333-3333-4333-8333-333333333333';
const now=()=>1700000000000;
const job=()=>({kind:'website_stage',target_id:id,photographer_id:pid,token,lease_until:new Date(now()+300000).toISOString(),objects:[{bucket:'lensflow-v2-private-media',key:pid+'/staging/website/'+id,size:null,etag:null}]});
function fixture(j=job(),options={}){
 let pending=j,exists=true;
 const events=[];
 const repository={claim:async()=>{const x=pending;pending=null;return x;},finish:async(_p,_j,error)=>{events.push(['finish',error]);if(options.finishFails)throw Error('db unavailable');return {state:error?'retry':'completed'};}};
 const provider={head:async()=>{events.push(['head']);if(options.headFails)throw Error('provider unavailable');return exists?{size:100,etag:'abc'}:null;},remove:async()=>{events.push(['remove']);if(!options.stillExists)exists=false;}};
 return {events,run:()=>runStorageReconciliation({repository,provider,photographerId:pid,now})};
}
test('deletion is confirmed absent before accounting completion',async()=>{
 const f=fixture();assert.deepEqual(await f.run(),{claimed:1,completed:1,retry:0,uncertain:0});
 assert.deepEqual(f.events,[['head'],['remove'],['head'],['finish',null]]);
});
test('unverified deletion preserves allocation for retry',async()=>{
 const f=fixture(job(),{stillExists:true});assert.equal((await f.run()).retry,1);assert.deepEqual(f.events.at(-1),['finish','DELETE_UNVERIFIED']);
});
test('provider failure is not treated as absence',async()=>{
 const f=fixture(job(),{headFails:true});assert.equal((await f.run()).retry,1);assert.deepEqual(f.events,[['head'],['finish','PROVIDER_UNAVAILABLE']]);
});
test('foreign tenant key or wrong bucket is rejected before provider access',async()=>{
 const j=job();j.objects[0].key='other/staging/'+id;const f=fixture(j);assert.equal((await f.run()).retry,1);assert.deepEqual(f.events,[['finish','INVALID_JOB']]);
});
test('registered metadata mismatch refuses deletion',async()=>{
 const j=job();j.kind='draft';j.objects=[{bucket:'lensflow-v2-private-media',key:pid+'/drafts/hero/'+id+'.webp',size:101,etag:'abc'}];
 const f=fixture(j);assert.equal((await f.run()).retry,1);assert.deepEqual(f.events,[['head'],['finish','OBJECT_METADATA_MISMATCH']]);
});
test('uncertain database completion halts the batch',async()=>{
 const f=fixture(job(),{finishFails:true});assert.equal((await f.run()).uncertain,1);
});
test('expired lease does not access storage',async()=>{
 const j=job();j.lease_until=new Date(now()-1).toISOString();const f=fixture(j);assert.equal((await f.run()).retry,1);assert.deepEqual(f.events,[['finish','DEADLINE_REACHED']]);
});
test('already absent object is completed idempotently without delete',async()=>{
 const j=job();let claimed=false;let heads=0;let finished=false;
 const result=await runStorageReconciliation({photographerId:pid,now,repository:{claim:async()=>claimed?null:(claimed=true,j),finish:async(_p,_j,e)=>{assert.equal(e,null);finished=true;return {state:'completed'};}},provider:{head:async()=>{heads++;return null;},remove:async()=>assert.fail('absent object should not be deleted')}});
 assert.equal(result.completed,1);assert.equal(heads,2);assert.equal(finished,true);
});
