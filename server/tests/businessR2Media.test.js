import test from 'node:test';
import assert from 'node:assert/strict';
import {validateBusinessMediaSelection,businessDraftKey,serviceDerivativeKey,presentBusinessServices,presentClientServiceMedia} from '../src/services/businessR2MediaService.js';
const pid='11111111-1111-4111-8111-111111111111',sid='22222222-2222-4222-8222-222222222222',uid='33333333-3333-4333-8333-333333333333',aid='44444444-4444-4444-8444-444444444444',pub='55555555-5555-4555-8555-555555555555';
const env={ENABLE_R2_WEBSITE_MEDIA:'true',R2_WEBSITE_MEDIA_PHOTOGRAPHER_ID:pid,MEDIA_STORAGE_PROVIDER:'supabase'};
const key=pid+'/published/service/'+sid+'/'+pub+'.webp';
test('branding accepts only explicit owned-slot selection contract',()=>{
 const input={slot:'logo',assetId:aid,confirm:true};
 assert.deepEqual(validateBusinessMediaSelection(input),input);
 assert.deepEqual(validateBusinessMediaSelection({slot:'profile',assetId:null,confirm:false}),{slot:'profile',assetId:null,confirm:false});
 for(const invalid of [{...input,slot:'service'},{...input,assetId:'bad'},{...input,confirm:'true'},{...input,url:'https://example.invalid'},{slot:'logo',confirm:true}])
  assert.throws(()=>validateBusinessMediaSelection(invalid),{code:'INVALID_PUBLIC_MEDIA'});
});
test('draft references bind exact tenant, slot, asset and branding entity',()=>{
 const row={slot:'logo',asset_id:aid,entity_id:pid,draft_key:pid+'/drafts/logo/'+aid+'.webp'};
 assert.equal(businessDraftKey(pid,row),row.draft_key);
 for(const changed of [{entity_id:sid},{slot:'profile'},{draft_key:'other/image.webp'},{asset_id:'invalid'}])
  assert.throws(()=>businessDraftKey(pid,{...row,...changed}),{code:'DRAFT_NOT_FOUND'});
});
test('service derivative key cannot refer to a private draft or another tenant/service',()=>{
 const row={service_id:sid,publication_id:pub,key};
 assert.equal(serviceDerivativeKey(pid,row),key);
 for(const changed of [{key:pid+'/drafts/service/'+aid+'.webp'},{key:uid+'/published/service/'+sid+'/'+pub+'.webp'},{service_id:uid},{publication_id:'bad'}])
  assert.equal(serviceDerivativeKey(pid,{...row,...changed}),null);
});
test('legacy and paused owner service presentation require no provider access',async()=>{
 const rows=[{service_id:sid,image_url:null}];
 assert.equal(await presentBusinessServices(pid,uid,rows,'legacy'),rows);
 assert.deepEqual(await presentBusinessServices(pid,uid,rows,'paused'),[{...rows[0],r2Mode:'paused'}]);
});
test('client booking catalogue signs only exact approved derivative results for returned services',async()=>{
 const calls=[];let closed=false;
 const rows=[{service_id:sid,publication_id:pub,key},{service_id:uid,publication_id:pub,key:'invalid'}];
 const services=[{service_id:sid,name:'Portrait'},{service_id:uid,name:'Other'}];
 const result=await presentClientServiceMedia(uid,pid,services,{env,query:async(sql,values)=>{calls.push({sql,values});return {rows:[{result:rows}]};},openStorage:async()=>({signRead:async(ref,opts)=>{calls.push({ref,opts});return {url:'https://example.invalid/signed'};},close:()=>{closed=true;}})});
 assert.deepEqual(result,[{...services[0],image_url:'https://example.invalid/signed'},services[1]]);
 assert.deepEqual(calls,[{sql:'select subscriptions.client_service_media_runtime($1::uuid,$2::uuid) as result',values:[uid,pid]},{ref:{category:'service',key},opts:{expiresIn:300}}]);
 assert.equal(closed,true);
});
test('disabled, missing or failed catalogue image delivery preserves booking availability',async()=>{
 const services=[{service_id:sid,name:'Portrait'}];
 const forbidden=async()=>{throw Error('Unexpected query');};
 assert.equal(await presentClientServiceMedia(uid,pid,services,{env:{},query:forbidden}),services);
 assert.deepEqual(await presentClientServiceMedia(uid,pid,services,{env,query:async()=>({rows:[{result:[]}]}),openStorage:forbidden}),services);
 assert.equal(await presentClientServiceMedia(uid,pid,services,{env,query:forbidden}),services);
});
