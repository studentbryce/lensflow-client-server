import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Readable} from 'node:stream';
import {publishPublicMedia,withdrawPublicMedia,reconcilePublicMedia} from '../src/storage/publicMediaPublicationService.js';
const photographerId='11111111-1111-4111-8111-111111111111',assetId='22222222-2222-4222-8222-222222222222',entityId='33333333-3333-4333-8333-333333333333',operationKey='44444444-4444-4444-8444-444444444444',publicationId='55555555-5555-4555-8555-555555555555',expectedPublicationId='66666666-6666-4666-8666-666666666666';
const bytes=Buffer.from('already normalized test fixture');
const hash=createHash('sha256').update(bytes).digest('hex');
const draftKey=photographerId+'/drafts/hero/'+assetId+'.webp';
const publicKey=photographerId+'/published/hero/'+entityId+'/'+publicationId+'.webp';
const row={publication_id:publicationId,photographer_id:photographerId,asset_id:assetId,entity_id:entityId,operation_key:operationKey,replaces_id:expectedPublicationId,slot:'hero',public_key:publicKey,byte_size:bytes.length,content_sha256:hash,state:'writing'};
function fixture({corrupt=false,live=false,badKey=false}={}){
 const calls=[];
 const repository={begin:async()=>{calls.push('begin');return {publication:{...row,state:live?'live':'writing'},claimed:!live,draft_key:badKey?'foreign/path':draftKey,draft_etag:'draft-etag'};},commit:async()=>{calls.push('commit');return {...row,state:'live'};}};
 const storage={provider:'r2',read:async(ref,{ifMatch})=>{calls.push('read:'+ref.category);const body=Buffer.from(bytes);if(corrupt&&ref.category==='website')body[0]^=1;assert.equal(ref.key,ref.category==='draft'?draftKey:publicKey);assert.equal(ifMatch,ref.category==='draft'?'draft-etag':'public-etag');return {body:Readable.from([body]),size:body.length,contentType:'image/webp',etag:ifMatch};},put:async(ref,body)=>{calls.push('put');assert.deepEqual(ref,{category:'website',key:publicKey});assert.deepEqual(body,bytes);return {size:body.length,contentType:'image/webp',etag:'public-etag'};}};
 return {calls,args:{repository,storage,photographerId,assetId,entityId,operationKey,expectedPublicationId,confirm:true,authorize:async()=>true}};
}
test('explicit confirmation and authorization required before allocation',async()=>{
 const {calls,args}=fixture();
 await assert.rejects(publishPublicMedia({...args,confirm:false}),{code:'PUBLICATION_CONFIRMATION_REQUIRED'});
 await assert.rejects(publishPublicMedia({...args,authorize:async()=>false}),{code:'PUBLICATION_NOT_FOUND'});
 assert.deepEqual(calls,[]);
});
test('replacement verifies private draft and public readback before commit; old object is not deleted',async()=>{
 const {calls,args}=fixture();
 assert.deepEqual(await publishPublicMedia(args),{publicationId,state:'live',retiringPublicationId:expectedPublicationId});
 assert.deepEqual(calls,['begin','read:draft','put','read:website','commit']);
});
test('same committed operation returns existing live version without storage writes',async()=>{
 const {calls,args}=fixture({live:true});
 assert.equal((await publishPublicMedia(args)).publicationId,publicationId);
 assert.deepEqual(calls,['begin']);
});
test('invalid draft key or corrupt derivative cannot commit',async()=>{
 const invalid=fixture({badKey:true});
 await assert.rejects(publishPublicMedia(invalid.args),{code:'INVALID_OBJECT_REF'});
 assert.deepEqual(invalid.calls,['begin']);
 const corrupt=fixture({corrupt:true});
 await assert.rejects(publishPublicMedia(corrupt.args),{code:'UPLOAD_METADATA_MISMATCH'});
 assert.deepEqual(corrupt.calls,['begin','read:draft','put','read:website']);
});
test('withdrawal changes publication state before physical cleanup',async()=>{
 const calls=[];
 const repository={withdraw:async a=>{calls.push(a);return {...row,state:'retiring'};}};
 assert.deepEqual(await withdrawPublicMedia({repository,photographerId,publicationId,confirm:true,authorize:async()=>true}),{publicationId,state:'retiring'});
 assert.deepEqual(calls,[{photographerId,publicationId,confirm:true}]);
});
test('cleanup requires nonlive allocation, drained writers, verified origin absence and cache withdrawal',async()=>{
 const calls=[];let state='live',present=true,cache=false;
 const repository={cleanup:async({action})=>{calls.push(action);return {...row,state:action==='complete'?'deleted':state};}};
 const storage={provider:'r2',remove:async()=>{calls.push('remove');},head:async()=>{calls.push('head');if(!present)throw Object.assign(Error('missing'),{code:'OBJECT_NOT_FOUND'});return {size:1};}};
 const args={repository,storage,photographerId,publicationId,apply:true,drained:true,verifyCacheWithdrawal:async()=>{calls.push('cache');return cache;}};
 await assert.rejects(reconcilePublicMedia(args),{code:'PUBLICATION_STILL_LIVE'});
 state='retiring';
 await assert.rejects(reconcilePublicMedia({...args,drained:false}),{code:'PUBLICATION_CLEANUP_UNVERIFIED'});
 await assert.rejects(reconcilePublicMedia(args),{code:'STORAGE_DELETE_UNVERIFIED'});
 present=false;await assert.rejects(reconcilePublicMedia(args),{code:'PUBLICATION_CACHE_UNVERIFIED'});
 assert.equal(calls.includes('complete'),false);
 cache=true;assert.equal((await reconcilePublicMedia(args)).state,'deleted');
 assert.deepEqual(calls.slice(-6),['inspect','begin','remove','head','cache','complete']);
});
