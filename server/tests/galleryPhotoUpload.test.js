import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {Readable} from 'node:stream';
import {createGalleryRuntimeRepository} from '../src/storage/galleryRuntimeRepository.js';
import {finalizeGalleryPhoto,boundedPhotoBytes,prepareGalleryPhoto} from '../src/storage/galleryPhotoUploadService.js';
import {signAuthorizedGalleryAsset} from '../src/storage/galleryMediaDelivery.js';
const photographerId='11111111-1111-4111-8111-111111111111',galleryId='22222222-2222-4222-8222-222222222222',reservationId='33333333-3333-4333-8333-333333333333',mediaId='44444444-4444-4444-8444-444444444444';
const row={photographer_id:photographerId,gallery_id:galleryId,reservation_id:reservationId,state:'reserved',byte_size:'3',content_type:'image/jpeg',staging_key:photographerId+'/staging/'+reservationId,final_key:photographerId+'/'+galleryId+'/'+reservationId+'.jpg'};
const info={size:3,contentType:'image/jpeg',etag:'"source"'};
function fixture({allowed=true,prepareError=false}={}){
 let current={...row};const calls=[];
 const repository={get:async()=>current,claimPhoto:async a=>{calls.push(['claim',a]);current={...current,state:'finalizing',media_id:mediaId,preview_bytes:a.previewBytes};return current;},commitPhoto:async a=>{calls.push(['commit',a]);current={...current,state:'committed_cleanup'};return current;}};
 const storage={head:async()=>info,copy:async(a,b,c)=>{calls.push(['copy',a,b,c]);return {...info,etag:'"original"'};},put:async(ref,body)=>{calls.push(['put',ref]);return {size:body.length,contentType:'image/webp',etag:'"preview"'};}};
 return {calls,args:{repository,storage,authorizeGallery:async()=>allowed,photographerId,galleryId,reservationId,fileName:'photo.jpg',businessName:'Test',prepare:async()=>{calls.push(['prepare']);if(prepareError)throw Error('bad photo');return Buffer.from('preview');}}};
}
test('photo finalization reserves preview before writing and commits both provider metadata records',async()=>{const {calls,args}=fixture();assert.equal((await finalizeGalleryPhoto(args)).mediaId,mediaId);assert.deepEqual(calls.map(c=>c[0]),['prepare','claim','copy','put','commit']);assert.equal(calls[1][1].previewBytes,7);assert.equal(calls[2][3].sourceEtag,'"source"');assert.equal(calls[4][1].previewEtag,'"preview"');assert.equal((await finalizeGalleryPhoto(args)).mediaId,mediaId);assert.equal(calls.length,5);});
test('unowned gallery cannot read or write',async()=>{const {calls,args}=fixture({allowed:false});await assert.rejects(finalizeGalleryPhoto(args),{code:'GALLERY_NOT_FOUND'});assert.equal(calls.length,0);});
test('failed image preparation does not claim or write',async()=>{const {calls,args}=fixture({prepareError:true});await assert.rejects(finalizeGalleryPhoto(args));assert.deepEqual(calls,[['prepare']]);});
test('bounded source rejects extra bytes and changed ETag',async()=>{const ref={category:'staging',key:'test/photo'};const body=async function*(){yield Buffer.from('abcd');};await assert.rejects(boundedPhotoBytes({read:async()=>({...info,body:body()})},ref,{size:3,type:'image/jpeg',etag:'"source"'}),{code:'UPLOAD_METADATA_MISMATCH'});await assert.rejects(boundedPhotoBytes({read:async()=>({...info,etag:'"other"',body:body()})},ref,{size:3,type:'image/jpeg',etag:'"source"'}),{code:'UPLOAD_METADATA_MISMATCH'});});
test('R2 delivery signs only exact authorized path and never falls back to Supabase',async()=>{const item={media_id:mediaId,gallery_id:galleryId,photographer_id:photographerId,storage_path:row.final_key,storage_provider:'r2',media_type:'image'};const gallery={gallery_id:galleryId,photographer_id:photographerId};const db={storage:{from(){throw Error('legacy fallback');}}};let closed=false;const opts={openStorage:async()=>({signRead:async(ref,options)=>{assert.equal(ref.key,row.final_key);assert.equal(options.expiresIn,60);return {url:'https://example.invalid/signed'};},close(){closed=true;}})};assert.equal(await signAuthorizedGalleryAsset(db,item,gallery,{path:row.final_key,expiresIn:300},opts),'https://example.invalid/signed');assert.equal(closed,true);assert.equal(await signAuthorizedGalleryAsset(db,item,gallery,{path:'foreign/path'},opts),null);assert.equal(await signAuthorizedGalleryAsset(db,item,gallery,{path:row.final_key},{openStorage:async()=>{throw Error('unavailable');}}),null);});

test('actual Sharp photo validation and watermarked WebP preparation',async()=>{
 const bytes=await sharp({create:{width:32,height:32,channels:3,background:'#334455'}}).png().toBuffer();
 const info={size:bytes.length,contentType:'image/png',etag:'"png"'};
 const storage={read:async()=>({...info,body:Readable.from([bytes])})};
 const preview=await prepareGalleryPhoto(storage,{category:'staging',key:'synthetic/photo'},info,'Test studio');
 assert.equal((await sharp(preview).metadata()).format,'webp');
 const declared={...info,contentType:'image/jpeg'};
 await assert.rejects(prepareGalleryPhoto({read:async()=>({...declared,body:Readable.from([bytes])})},{category:'staging',key:'synthetic/photo'},declared,'Test studio'),{code:'UPLOAD_CONTENT_INVALID'});
});
test('runtime repository binds verified identity, gallery and fixed action',async()=>{
 let args;const repo=createGalleryRuntimeRepository({query:async(...v)=>{args=v;return {rows:[{reservation:row}]};},userId:'verified-user',galleryId,photographerId});
 await repo.get({photographerId,reservationId});assert.equal(args[1][0],'verified-user');assert.equal(args[1][1],galleryId);assert.equal(args[1][2],'get');
 await assert.rejects(repo.get({photographerId:'foreign',reservationId}),{code:'GALLERY_NOT_FOUND'});
});
