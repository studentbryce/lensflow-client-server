import {createHash} from 'node:crypto';
import {boundedPhotoBytes} from './galleryPhotoUploadService.js';
import {r2PreviewPathIsValid,originalPathIsValid,watermarkForBusiness} from '../services/mediaPreviewPaths.js';
import {createWatermarkedPreview} from '../services/imagePreviewProcessor.js';
import {fail,objectRef} from './storageContract.js';

const digest=buffer=>createHash('sha256').update(buffer).digest('hex');
const MAX_PREVIEW=10*1024*1024;
async function readVerified(storage,path,{size,type,maxSize}){
  const ref=objectRef({category:'gallery',key:path});
  const info=await storage.head(ref);
  if(info.size<1||info.size>maxSize||info.contentType!==type||(size!==undefined&&info.size!==size))
    fail('UPLOAD_METADATA_MISMATCH','Registered gallery object metadata differs.');
  return boundedPhotoBytes(storage,ref,{size:info.size,type,etag:info.etag});
}
// These inputs are already resolved through the user's RLS-scoped gallery
// query. The private runtime independently resolves ownership on each write.
async function inputs(storage,media){
  const {photographer_id:pid,gallery_id:gid,media_id:mid}=media;
  if(media.storage_provider!=='r2'||media.media_type!=='image'||!originalPathIsValid(media.storage_path,pid,gid)||
     !r2PreviewPathIsValid(media.thumbnail_path,pid,gid,mid))
    fail('INVALID_OBJECT_REF','Invalid registered gallery preview.');
  const original=await readVerified(storage,media.storage_path,{size:Number(media.file_size),type:media.mime_type,maxSize:25*1024*1024});
  const oldPreview=await readVerified(storage,media.thumbnail_path,{type:'image/webp',maxSize:MAX_PREVIEW});
  return {original,oldPreview};
}
export async function inspectR2GalleryPreview({storage,media}){
  const {original,oldPreview}=await inputs(storage,media);
  return {media_id:media.media_id,thumbnail_path:media.thumbnail_path,existing_preview_bytes:oldPreview.length,
    existing_preview_sha256:digest(oldPreview),original_bytes:original.length,original_sha256:digest(original),
    safe_to_attempt:true,writes_performed:false};
}
export async function regenerateR2GalleryPreview({query,storage,userId,media,businessName,processor=createWatermarkedPreview}){
  const {original,oldPreview}=await inputs(storage,media);
  const generated=await processor(original,{watermarkText:watermarkForBusiness(businessName)});
  if(!Buffer.isBuffer(generated?.buffer)||generated.buffer.length<1||generated.buffer.length>MAX_PREVIEW||
     generated.contentType!=='image/webp'||!Number.isInteger(generated.width)||!Number.isInteger(generated.height)||
     generated.width<1||generated.height<1||generated.width>1600||generated.height>1600)
    fail('INVALID_GENERATED_PREVIEW','Invalid generated preview.');
  const previousHash=digest(oldPreview),nextHash=digest(generated.buffer);
  if(previousHash===nextHash)fail('PREVIEW_UNCHANGED','Generated preview is identical; no files were changed.');
  const call=async(action,input)=>{
    const result=await query('select subscriptions.gallery_preview_runtime($1::uuid,$2::uuid,$3::uuid,$4::text,$5::jsonb) as revision',
      [userId,media.gallery_id,media.media_id,action,JSON.stringify(input)]);
    const row=result?.rows?.[0]?.revision;
    if(row?.media_id!==media.media_id||row.gallery_id!==media.gallery_id||row.photographer_id!==media.photographer_id||
       row.previous_path!==media.thumbnail_path||!r2PreviewPathIsValid(row.replacement_path,media.photographer_id,media.gallery_id,media.media_id)||
       row.replacement_path===media.thumbnail_path||Number(row.byte_size)!==generated.buffer.length)
      fail('PREVIEW_REVISION_PENDING','Preview revision requires reconciliation.');
    return row;
  };
  const claimed=await call('claim',{previousPath:media.thumbnail_path,size:generated.buffer.length});
  if(claimed.state!=='pending')fail('PREVIEW_REVISION_PENDING','Preview revision requires reconciliation.');
  const ref=objectRef({category:'gallery',key:claimed.replacement_path});
  const saved=await storage.put(ref,generated.buffer,{type:'image/webp'});
  if(saved.size!==generated.buffer.length||saved.contentType!=='image/webp'||!saved.etag)
    fail('UPLOAD_METADATA_MISMATCH','Replacement preview metadata mismatch.');
  const readBack=await boundedPhotoBytes(storage,ref,{size:saved.size,type:'image/webp',etag:saved.etag});
  if(digest(readBack)!==nextHash)fail('UPLOAD_METADATA_MISMATCH','Replacement preview verification failed.');
  const committed=await call('commit',{revisionId:claimed.revision_id,size:saved.size,etag:saved.etag});
  if(committed.state!=='committed'||committed.revision_id!==claimed.revision_id||committed.replacement_path!==claimed.replacement_path)
    fail('PREVIEW_REVISION_PENDING','Preview revision requires reconciliation.');
  return {media_id:media.media_id,thumbnail_path:committed.replacement_path,backup_path:media.thumbnail_path,
    original_unchanged:true,original_sha256_before:digest(original),previous_preview_sha256:previousHash,new_preview_sha256:nextHash,
    width:generated.width,height:generated.height,content_type:'image/webp'};
}
