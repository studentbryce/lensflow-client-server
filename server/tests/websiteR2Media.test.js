import test from 'node:test';
import assert from 'node:assert/strict';
import {websiteMediaConfigured,websiteMediaEnabled,websiteMediaMode,websiteMediaPresentation} from '../src/services/websiteR2MediaService.js';
const pid='11111111-1111-4111-8111-111111111111',userId='22222222-2222-4222-8222-222222222222',other='33333333-3333-4333-8333-333333333333';
const env={R2_WEBSITE_MEDIA_PHOTOGRAPHER_ID:pid,ENABLE_R2_WEBSITE_MEDIA:'true',MEDIA_STORAGE_PROVIDER:'supabase'};
test('website R2 mode requires explicit selected tenant and local-only flag',()=>{
 assert.equal(websiteMediaConfigured(pid,env),true);
 assert.equal(websiteMediaEnabled(pid,env),true);
 assert.equal(websiteMediaEnabled(other,env),false);
 assert.equal(websiteMediaEnabled(pid,{}),false);
 for(const overrides of [{ENABLE_R2_WEBSITE_MEDIA:'false'},{VERCEL:'1'},{NODE_ENV:'production'},{ENABLE_R2_GALLERY_PILOT:'true'},{ENABLE_R2_GALLERY_UPLOADS:'true'},{MEDIA_STORAGE_PROVIDER:'r2'}])
  assert.equal(websiteMediaEnabled(pid,{...env,...overrides}),false);
});
test('nonselected account remains legacy without runtime query',async()=>{
 const query=async()=>{throw Error('Unexpected query');};
 assert.deepEqual(await websiteMediaMode(other,userId,{env,query}),{mode:'legacy'});
});
test('selected paused account cannot fall back to legacy',async()=>{
 const query=async()=>{throw Error('Unexpected query');};
 assert.deepEqual(await websiteMediaMode(pid,userId,{env:{...env,ENABLE_R2_WEBSITE_MEDIA:'false'},query}),{mode:'paused'});
});
test('active mode binds authenticated user and requires matching eligible inventory',async()=>{
 const calls=[];
 const query=async(sql,values)=>{calls.push({sql,values});return {rows:[{result:{photographer_id:pid,eligible:true,attachments:[]}}]};};
 assert.deepEqual(await websiteMediaMode(pid,userId,{env,query}),{mode:'r2',attachments:[]});
 assert.deepEqual(calls,[{sql:'select subscriptions.website_media_runtime($1::uuid,$2::text,$3::jsonb) as result',values:[userId,'status','{}']}]);
 for(const result of [{photographer_id:pid,eligible:false,attachments:[]},{photographer_id:other,eligible:true,attachments:[]},{photographer_id:pid,eligible:true,attachments:null}]){
  assert.deepEqual(await websiteMediaMode(pid,userId,{env,query:async()=>({rows:[{result}]})}),{mode:'paused'});
 }
});
test('paused and legacy presentation do not create storage connections',async()=>{
 assert.deepEqual(await websiteMediaPresentation(pid,{mode:'paused'}),{mode:'paused'});
 assert.deepEqual(await websiteMediaPresentation(pid,{mode:'legacy'}),{mode:'legacy'});
});
