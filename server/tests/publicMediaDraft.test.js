import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {Readable} from 'node:stream';
import {preparePublicMediaDraft,savePrivatePublicMediaDraft,removePrivatePublicMediaDraft} from '../src/storage/publicMediaDraftService.js';
import {createR2Adapter} from '../src/storage/r2Storage.js';

const photographerId='11111111-1111-4111-8111-111111111111',assetId='22222222-2222-4222-8222-222222222222',operationKey='33333333-3333-4333-8333-333333333333';
const draftKey=photographerId+'/drafts/service/'+assetId+'.webp';
async function png(){return sharp({create:{width:1800,height:900,channels:3,background:'#123456'}}).png().toBuffer();}
test('normalizes supported single-frame input into bounded WebP without enlargement or embedded metadata',async()=>{
  const image=await preparePublicMediaDraft(await png(),{slot:'logo',type:'image/png'});
  const m=await sharp(image.buffer).metadata();
  assert.equal(m.format,'webp');assert.equal(m.width,1024);assert.equal(m.height,512);
  assert.equal(m.exif,undefined);assert.equal(m.xmp,undefined);
  assert.equal(image.sha256.length,64);assert.ok(image.size<=5242880);
});
test('rejects declared format mismatch, unsupported slots and invalid image bytes',async()=>{
  const bytes=await png();
  await assert.rejects(preparePublicMediaDraft(bytes,{slot:'service',type:'image/jpeg'}),{code:'INVALID_PUBLIC_MEDIA'});
  await assert.rejects(preparePublicMediaDraft(bytes,{slot:'constructor',type:'image/png'}),{code:'INVALID_PUBLIC_MEDIA'});
  await assert.rejects(preparePublicMediaDraft(Buffer.from('not an image'),{slot:'hero',type:'image/png'}),{code:'INVALID_PUBLIC_MEDIA'});
});
function fixture({corrupt=false}={}){
 let row,stored;const calls=[];
 const repository={
   allocate:async a=>{calls.push('allocate');row??={asset_id:assetId,photographer_id:photographerId,operation_key:a.operationKey,slot:a.slot,draft_key:draftKey,byte_size:a.size,content_sha256:a.sha256,state:'allocated'};return row;},
   claim:async()=>{calls.push('claim');row={...row,state:'writing'};return row;},
   commit:async()=>{calls.push('commit');row={...row,state:'draft'};return row;}
 };
 const storage={provider:'r2',put:async(ref,bytes)=>{calls.push('put');assert.deepEqual(ref,{category:'draft',key:draftKey});stored=Buffer.from(bytes);return {size:bytes.length,contentType:'image/webp',etag:'verified'};},read:async(ref,opts)=>{calls.push('read');assert.equal(ref.category,'draft');assert.equal(opts.ifMatch,'verified');const body=Buffer.from(stored);if(corrupt)body[0]^=1;return {size:body.length,contentType:'image/webp',etag:'verified',body:Readable.from([body])};}};
 return {calls,args:{repository,storage,photographerId,operationKey,slot:'service',type:'image/png',authorize:async()=>true}};
}
test('draft reserves and claims before private write, verifies readback then registers; repeated operation is idempotent',async()=>{
 const {calls,args}=fixture();args.bytes=await png();
 assert.deepEqual(await savePrivatePublicMediaDraft(args),{assetId,state:'draft'});
 assert.deepEqual(calls,['allocate','claim','put','read','commit']);
 await savePrivatePublicMediaDraft(args);
 assert.deepEqual(calls,['allocate','claim','put','read','commit','allocate']);
});
test('denied access does not allocate; corrupt readback retains write liability without commit',async()=>{
 const {calls,args}=fixture({corrupt:true});args.bytes=await png();
 await assert.rejects(savePrivatePublicMediaDraft({...args,authorize:async()=>false}),{code:'DRAFT_NOT_FOUND'});
 assert.deepEqual(calls,[]);
 await assert.rejects(savePrivatePublicMediaDraft(args),{code:'UPLOAD_METADATA_MISMATCH'});
 assert.deepEqual(calls,['allocate','claim','put','read']);
});
test('draft cleanup requires drained writers and provider absence before completion',async()=>{
 const calls=[];let present=true;
 const row={asset_id:assetId,photographer_id:photographerId,slot:'service',draft_key:draftKey,state:'draft'};
 const repository={remove:async({action})=>{calls.push(action);return {...row,state:action==='begin'?'deleting':action==='complete'?'deleted':'draft'};}};
 const storage={provider:'r2',remove:async()=>{calls.push('remove');},head:async()=>{calls.push('head');if(!present)throw Object.assign(Error('missing'),{code:'OBJECT_NOT_FOUND'});return {size:1};}};
 const args={repository,storage,photographerId,assetId};
 await removePrivatePublicMediaDraft(args);assert.deepEqual(calls,['inspect']);
 await assert.rejects(removePrivatePublicMediaDraft({...args,apply:true}),{code:'DRAFT_CLEANUP_UNVERIFIED'});
 await assert.rejects(removePrivatePublicMediaDraft({...args,apply:true,drained:true}),{code:'STORAGE_DELETE_UNVERIFIED'});
 assert.equal(calls.includes('complete'),false);
 present=false;assert.equal((await removePrivatePublicMediaDraft({...args,apply:true,drained:true})).state,'deleted');
 assert.equal(calls.at(-1),'complete');
});
test('R2 draft category is private; public derivative categories use public bucket',async()=>{
 const calls=[];
 class HeadObjectCommand{constructor(input){this.input=input;}}
 const adapter=createR2Adapter({client:{send:async command=>{calls.push(command.input.Bucket);return {ContentLength:1,ContentType:'image/webp',ETag:'test'};}},commands:{HeadObjectCommand},config:{privateBucket:'private',publicBucket:'public'}});
 for(const category of ['draft','gallery','staging','website','portfolio','service'])await adapter.head({category,key:'test/object.webp'});
 assert.deepEqual(calls,['private','private','private','public','public','public']);
});
