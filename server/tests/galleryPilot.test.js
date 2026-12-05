import test from 'node:test';
import assert from 'node:assert/strict';
import {galleryUploadMode,r2GalleryUploadsEnabled,r2GalleryPilotEnabled} from '../src/config/galleryRuntimeDb.js';

const galleryId='11111111-1111-4111-8111-111111111111';
const userId='22222222-2222-4222-8222-222222222222';
const env={MEDIA_STORAGE_PROVIDER:'supabase',ENABLE_R2_GALLERY_UPLOADS:'false',ENABLE_R2_GALLERY_PILOT:'true',GALLERY_R2_PILOT_GALLERY_ID:galleryId};
const pilot={enabled:true,gallery_id:galleryId,limit_bytes:104857600,registered_bytes:1000,reserved_bytes:1000};
const unexpected=async()=>{throw Error('database lookup must not execute');};

test('local pilot requires explicit configuration and is not broad activation',()=>{
  assert.equal(r2GalleryPilotEnabled(env),true);
  assert.equal(r2GalleryUploadsEnabled(env),false);
  for(const override of [{ENABLE_R2_GALLERY_PILOT:'false'},{VERCEL:'1'},{NODE_ENV:'production'},{MEDIA_STORAGE_PROVIDER:'r2'}]){
    assert.equal(r2GalleryPilotEnabled({...env,...override}),false);
  }
});
test('other galleries retain legacy storage without querying pilot database',async()=>{
  assert.deepEqual(await galleryUploadMode({userId,galleryId:'other',env,query:unexpected}),{mode:'legacy'});
});
test('configured pilot requires database approval and binds user and gallery',async()=>{
  const result=await galleryUploadMode({userId,galleryId,env,query:async(sql,values)=>{
    assert.equal(sql,'select subscriptions.gallery_pilot_runtime($1::uuid,$2::uuid) as pilot');
    assert.deepEqual(values,[userId,galleryId]);return {rows:[{pilot}]};
  }});
  assert.deepEqual(result,{mode:'pilot',pilot});
  assert.deepEqual(await galleryUploadMode({userId,galleryId,env,query:async()=>({rows:[{pilot:{enabled:false}}]})}),{mode:'paused'});
});
test('pause, production environment and conflicting flags never fall back for selected gallery',async()=>{
  for(const override of [{ENABLE_R2_GALLERY_PILOT:'false'},{VERCEL:'1'},{NODE_ENV:'production'},{ENABLE_R2_GALLERY_UPLOADS:'true'}]){
    assert.deepEqual(await galleryUploadMode({userId,galleryId,env:{...env,...override},query:unexpected}),{mode:'paused'});
  }
  assert.equal(r2GalleryUploadsEnabled({...env,ENABLE_R2_GALLERY_UPLOADS:'true'}),false);
});
test('malformed allocation cannot enable pilot uploads',async()=>{
  await assert.rejects(galleryUploadMode({userId,galleryId,env,query:async()=>({rows:[{pilot:{...pilot,limit_bytes:104857601}}]})}),{code:'INVALID_STORAGE_CONFIG'});
  assert.deepEqual(await galleryUploadMode({userId,galleryId,env,query:async()=>({rows:[{pilot:{...pilot,gallery_id:'other'}}]})}),{mode:'paused'});
});
test('future broad activation requires separate flag and unselected gallery',async()=>{
  assert.deepEqual(await galleryUploadMode({userId,galleryId,env:{ENABLE_R2_GALLERY_UPLOADS:'true'},query:unexpected}),{mode:'full'});
  assert.deepEqual(await galleryUploadMode({userId,galleryId,env:{},query:unexpected}),{mode:'legacy'});
});
