import test from 'node:test';
import assert from 'node:assert/strict';
import {deleteR2GalleryMedia,recoverR2GalleryReservation,removeVerifiedGalleryObjects} from '../src/storage/galleryMediaLifecycle.js';
const paths=['tenant/gallery/original.jpg','tenant/gallery/previews/photo.webp'];
const absent=()=>Object.assign(new Error('Absent'),{code:'OBJECT_NOT_FOUND'});
function mockStorage({remain=false,unavailable=false}={}){
 const calls=[];return {calls,provider:'r2',remove:async ref=>{calls.push(['delete',ref.key]);},head:async ref=>{calls.push(['head',ref.key]);if(unavailable)throw Object.assign(new Error('Offline'),{code:'STORAGE_UNAVAILABLE'});if(!remain)throw absent();return {size:1};}};
}
function deletionQuery(calls,{completed=false}={}){
 return async(sql,args)=>{assert.match(sql,/gallery_delete_runtime/);const action=args[3];calls.push(action);return {rows:[{deletion:{media_id:'m',completed:completed||action==='complete',paths:completed||action==='complete'?[]:paths}}]};};
}
test('deletion releases accounting only after exact objects are verified absent',async()=>{const storage=mockStorage();const result=await deleteR2GalleryMedia({query:deletionQuery(storage.calls),storage,userId:'u',galleryId:'g',mediaId:'m'});assert.equal(result.deleted,true);assert.deepEqual(storage.calls,['begin',['delete',paths[0]],['head',paths[0]],['delete',paths[1]],['head',paths[1]],'complete']);});
test('remaining object or unavailable HEAD leaves pending accounting',async()=>{for(const opts of [{remain:true},{unavailable:true}]){const storage=mockStorage(opts);await assert.rejects(deleteR2GalleryMedia({query:deletionQuery(storage.calls),storage,userId:'u',galleryId:'g',mediaId:'m'}));assert.ok(!storage.calls.includes('complete'));}});
test('already completed deletion is idempotent',async()=>{const storage=mockStorage();await deleteR2GalleryMedia({query:deletionQuery(storage.calls,{completed:true}),storage,userId:'u',galleryId:'g',mediaId:'m'});assert.deepEqual(storage.calls,['begin']);});
test('invalid allocated path rejects before any object mutation',async()=>{const storage=mockStorage();await assert.rejects(removeVerifiedGalleryObjects(storage,[paths[0],'../bad']));assert.deepEqual(storage.calls,[]);});
test('recovery is inspect-only by default and requires an explicit drained-writer confirmation',async()=>{const calls=[];const storage=mockStorage();const query=async(_sql,args)=>{calls.push(args[1]);return {rows:[{recovery:{state:'finalizing',eligible:true,paths}}]};};await recoverR2GalleryReservation({query,storage,reservationId:'r'});assert.deepEqual(calls,['inspect']);await assert.rejects(recoverR2GalleryReservation({query,storage,reservationId:'r',apply:true}),{code:'RESERVATION_CLEANUP_UNVERIFIED'});assert.deepEqual(storage.calls,[]);});
test('recovery completes only after provider absence for every allocated key',async()=>{const storage=mockStorage();const query=async(_sql,args)=>{storage.calls.push(args[1]);return {rows:[{recovery:{state:args[1]==='complete'?'cancelled':'finalizing',eligible:true,paths:args[1]==='complete'?[]:paths}}]};};assert.equal((await recoverR2GalleryReservation({query,storage,reservationId:'r',apply:true,drained:true})).state,'cancelled');assert.deepEqual(storage.calls,['inspect','begin',['delete',paths[0]],['head',paths[0]],['delete',paths[1]],['head',paths[1]],'complete']);});
