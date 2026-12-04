import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {regenerateR2GalleryPreview} from '../src/storage/galleryPreviewRevision.js';
import {clientDisplayAsset} from '../src/services/clientMediaAccess.js';
import {r2PreviewPathIsValid} from '../src/services/mediaPreviewPaths.js';
const pid='11111111-1111-4111-8111-111111111111',gid='22222222-2222-4222-8222-222222222222',mid='33333333-3333-4333-8333-333333333333',rid='44444444-4444-4444-8444-444444444444';
const original=pid+'/'+gid+'/photo.jpg',oldPath=pid+'/'+gid+'/previews/'+mid+'.webp',newPath=pid+'/'+gid+'/previews/'+mid+'/'+rid+'.webp';
const media={photographer_id:pid,gallery_id:gid,media_id:mid,storage_provider:'r2',storage_path:original,thumbnail_path:oldPath,media_type:'image',mime_type:'image/jpeg',file_size:3,is_downloadable:false};
function fixture({identical=false,corrupt=false}={}){
 const calls=[],objects=new Map([[original,{bytes:Buffer.from('img'),type:'image/jpeg',etag:'"original"'}],[oldPath,{bytes:Buffer.from('old'),type:'image/webp',etag:'"old"'}]]);
 const meta=key=>{const o=objects.get(key);return {size:o.bytes.length,contentType:o.type,etag:o.etag};};
 const storage={head:async ref=>meta(ref.key),read:async(ref,{ifMatch})=>{assert.equal(ifMatch,meta(ref.key).etag);return {...meta(ref.key),body:Readable.from([objects.get(ref.key).bytes])};},put:async(ref,bytes)=>{calls.push('put');assert.equal(ref.key,newPath);assert.equal(objects.has(ref.key),false);objects.set(ref.key,{bytes:corrupt?Buffer.from('bad'):bytes,type:'image/webp',etag:'"new"'});return meta(ref.key);}};
 const query=async(sql,args)=>{assert.match(sql,/gallery_preview_runtime/);calls.push(args[3]);return {rows:[{revision:{media_id:mid,gallery_id:gid,photographer_id:pid,previous_path:oldPath,replacement_path:newPath,revision_id:rid,byte_size:3,state:args[3]==='claim'?'pending':'committed'}}]};};
 const processor=async()=>({buffer:Buffer.from(identical?'old':'new'),contentType:'image/webp',width:32,height:32});
 return {calls,objects,args:{query,storage,userId:'verified-user',media,businessName:'Studio',processor}};
}
test('replacement reserves bytes, verifies immutable new object, then switches database pointer',async()=>{const {calls,objects,args}=fixture();const result=await regenerateR2GalleryPreview(args);assert.deepEqual(calls,['claim','put','commit']);assert.equal(result.thumbnail_path,newPath);assert.equal(result.backup_path,oldPath);assert.equal(objects.get(oldPath).bytes.toString(),'old');assert.equal(objects.get(original).bytes.toString(),'img');});
test('identical or failed read-back cannot change registered preview',async()=>{const same=fixture({identical:true});await assert.rejects(regenerateR2GalleryPreview(same.args),{code:'PREVIEW_UNCHANGED'});assert.deepEqual(same.calls,[]);const bad=fixture({corrupt:true});await assert.rejects(regenerateR2GalleryPreview(bad.args),{code:'UPLOAD_METADATA_MISMATCH'});assert.deepEqual(bad.calls,['claim','put']);});
test('client delivery accepts only the current registered R2 revision, not arbitrary backup paths or versioned legacy paths',()=>{const gallery={photographer_id:pid,gallery_id:gid,allow_downloads:false};assert.equal(r2PreviewPathIsValid(newPath,pid,gid,mid),true);assert.equal(r2PreviewPathIsValid(pid+'/'+gid+'/previews/backups/'+mid+'/'+rid+'.webp',pid,gid,mid),false);assert.deepEqual(clientDisplayAsset({...media,thumbnail_path:newPath},gallery),{path:newPath,expiresIn:300});assert.equal(clientDisplayAsset({...media,storage_provider:'supabase',thumbnail_path:newPath},gallery),null);});
