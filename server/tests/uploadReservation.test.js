import test from 'node:test';
import assert from 'node:assert/strict';
import {createUploadReservationService} from '../src/storage/uploadReservationService.js';
import {createUploadReservationRepository} from '../src/storage/uploadReservationRepository.js';
const photographerId='11111111-1111-4111-8111-111111111111';
const galleryId='22222222-2222-4222-8222-222222222222';
const reservationId='33333333-3333-4333-8333-333333333333';
const operationKey='44444444-4444-4444-8444-444444444444';
const args={photographerId,galleryId,reservationId};
const input={photographerId,galleryId,operationKey,size:100,type:'image/jpeg'};
const time=Date.parse('2026-12-05T00:00:00Z');
function setup({patch={},info={size:100,contentType:'image/jpeg',etag:'"stage"'},allow=true,verify=true,copyError=false}={}){
 let row={photographer_id:photographerId,gallery_id:galleryId,reservation_id:reservationId,operation_key:operationKey,byte_size:'100',content_type:'image/jpeg',state:'reserved',staging_key:photographerId+'/staging/'+reservationId,final_key:photographerId+'/'+galleryId+'/'+reservationId+'.jpg',sign_until:new Date(time+60000).toISOString(),...patch};
 const calls=[];
 const repository={async reserve(){calls.push('reserve');return row;},async get(){calls.push('get');return row;},async claim(){calls.push('claim');if(row.state!=='reserved')throw Error('claim conflict');row={...row,state:'finalizing'};return row;},async commit(data){calls.push(['commit',data]);row={...row,state:'committed_cleanup',finalized_object_id:'object-id'};return row;},async cancel(){calls.push('cancel');row={...row,state:'cancelled_cleanup'};return row;}};
 const storage={provider:'r2',async signUpload(ref,opts){calls.push(['sign',ref,opts]);return {url:'https://example.invalid/staged'};},async head(){calls.push('head');return info;},async copy(source,target,opts){calls.push(['copy',source,target,opts]);if(copyError)throw Error('copy failed');return {...info,etag:'"final"'};}};
 const service=createUploadReservationService({repository,storage,authorizeGallery:async()=>allow,verifyContent:async data=>{calls.push(['verify',data.etag]);return verify;},now:()=>time});
 return {service,calls};
}
test('reserve before signing; fixed signing deadline',async()=>{const {service,calls}=setup();const result=await service.begin(input);assert.equal(result.reservationId,reservationId);assert.equal(calls[0],'reserve');assert.equal(calls[1][1].category,'staging');assert.equal(calls[1][2].expiresIn,55);});
test('unowned gallery rejected before storage or repository',async()=>{const {service,calls}=setup({allow:false});await assert.rejects(service.begin(input),{code:'GALLERY_NOT_FOUND'});assert.deepEqual(calls,[]);});
test('expired signing window does not issue a URL',async()=>{const {service,calls}=setup({patch:{sign_until:new Date(time).toISOString()}});await assert.rejects(service.begin(input),{code:'RESERVATION_EXPIRED'});assert.deepEqual(calls,['reserve']);});
test('mismatched provider metadata fails before finalization claim',async()=>{const {service,calls}=setup({info:{size:99,contentType:'image/jpeg',etag:'"stage"'}});await assert.rejects(service.finalize(args),{code:'UPLOAD_METADATA_MISMATCH'});assert.deepEqual(calls,['get','head']);});
test('content validation failure does not claim or copy',async()=>{const {service,calls}=setup({verify:false});await assert.rejects(service.finalize(args),{code:'UPLOAD_CONTENT_INVALID'});assert.deepEqual(calls,['get','head',['verify','"stage"']]);});
test('finalize validates source, claims, conditional copies and commits actual metadata once',async()=>{const {service,calls}=setup();const result=await service.finalize(args);assert.equal(result.objectId,'object-id');assert.equal(calls[3],'claim');assert.equal(calls[4][3].sourceEtag,'"stage"');assert.equal(calls[5][1].etag,'"final"');assert.equal((await service.finalize(args)).objectId,'object-id');assert.equal(calls.filter(c=>Array.isArray(c)&&c[0]==='copy').length,1);});
test('failed copy leaves claim for reconciliation; retry does not copy again',async()=>{const {service,calls}=setup({copyError:true});await assert.rejects(service.finalize(args));await assert.rejects(service.finalize(args),{code:'RESERVATION_NOT_FINALIZABLE'});assert.equal(calls.filter(c=>Array.isArray(c)&&c[0]==='copy').length,1);});
test('cancellation holds staging; no object deletion or release in request path',async()=>{const {service,calls}=setup();assert.equal((await service.cancel(args)).state,'cancelled_cleanup');assert.deepEqual(calls,['get','cancel']);});
test('SQL repository uses fixed statements and bound parameters',async()=>{let queryArgs;const repo=createUploadReservationRepository(async(...data)=>{queryArgs=data;return {rows:[{reservation_id:reservationId}]};});assert.equal((await repo.reserve(input)).reservation_id,reservationId);assert.match(queryArgs[0],/reserve_gallery_upload\(\$1::uuid/);assert.deepEqual(queryArgs[1],[photographerId,galleryId,operationKey,100,'image/jpeg']);});
