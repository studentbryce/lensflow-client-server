import sharp from 'sharp';
import {createWatermarkedPreview} from '../services/imagePreviewProcessor.js';
import {watermarkForBusiness,previewPathForMedia} from '../services/mediaPreviewPaths.js';
import {fail,objectRef} from './storageContract.js';

const TYPES={'image/jpeg':'jpeg','image/png':'png','image/webp':'webp'};
const LIMIT=25*1024*1024;
const PREVIEW_LIMIT=10*1024*1024;
function checked(info,size,type){
  if(!info||info.size!==size||info.contentType!==type||typeof info.etag!=='string'||!info.etag)
    fail('UPLOAD_METADATA_MISMATCH','Stored photo does not match its reservation.');
  return info;
}
export async function boundedPhotoBytes(storage,ref,{size,type,etag}){
  if(!Number.isSafeInteger(size)||size<1||size>LIMIT||!TYPES[type]||!etag)
    fail('INVALID_UPLOAD_RESERVATION','Invalid photo reservation.');
  const source=await storage.read(ref,{ifMatch:etag});
  const chunks=[];let total=0;
  try{
    checked(source,size,type);
    if(source.etag!==etag)fail('UPLOAD_METADATA_MISMATCH','Photo changed during verification.');
    for await(const part of source.body){
      const chunk=Buffer.from(part);
      total+=chunk.length;
      if(total>size||total>LIMIT)fail('UPLOAD_METADATA_MISMATCH','Photo length changed.');
      chunks.push(chunk);
    }
  }finally{source?.body?.destroy?.();}
  if(total!==size)fail('UPLOAD_METADATA_MISMATCH','Photo length changed.');
  return Buffer.concat(chunks,total);
}
export async function prepareGalleryPhoto(storage,ref,info,businessName){
  const bytes=await boundedPhotoBytes(storage,ref,{size:info.size,type:info.contentType,etag:info.etag});
  const meta=await sharp(bytes,{limitInputPixels:40000000,failOn:'error'}).metadata();
  if(meta.format!==TYPES[info.contentType]||(meta.pages??1)!==1)
    fail('UPLOAD_CONTENT_INVALID','Only supported single-frame photographs are accepted.');
  const preview=await createWatermarkedPreview(bytes,{watermarkText:watermarkForBusiness(businessName)});
  if(!Buffer.isBuffer(preview.buffer)||preview.buffer.length<1||preview.buffer.length>PREVIEW_LIMIT)
    fail('INVALID_PREVIEW_SIZE','Protected preview exceeds the processing allowance.');
  return preview.buffer;
}
// Not a route. The caller must authenticate, resolve photographer identity,
// check gallery ownership and provide a trusted narrow SQL repository.
export async function finalizeGalleryPhoto({repository,storage,authorizeGallery,photographerId,galleryId,reservationId,fileName,businessName,prepare=prepareGalleryPhoto}){
  if(await authorizeGallery({photographerId,galleryId})!==true)fail('GALLERY_NOT_FOUND','Gallery not available.');
  if(typeof fileName!=='string'||!fileName.trim()||fileName.length>255||[...fileName].some(c=>c.charCodeAt(0)<32||c.charCodeAt(0)===127))
    fail('INVALID_FILE','Invalid photo name.');
  const args={photographerId,reservationId};
  const row=await repository.get(args);
  if(row?.photographer_id!==photographerId||row.gallery_id!==galleryId||row.reservation_id!==reservationId)
    fail('RESERVATION_NOT_FOUND','Upload reservation not available.');
  if(['committed_cleanup','completed'].includes(row.state)&&row.media_id)return {mediaId:row.media_id,state:row.state};
  if(row.state!=='reserved'||!TYPES[row.content_type])fail('RESERVATION_NOT_FINALIZABLE','Photo cannot be finalized.');
  const stage=objectRef({category:'staging',key:row.staging_key});
  const target=objectRef({category:'gallery',key:row.final_key});
  const info=checked(await storage.head(stage),Number(row.byte_size),row.content_type);
  const preview=await prepare(storage,stage,info,businessName);
  if(!Buffer.isBuffer(preview)||preview.length<1||preview.length>PREVIEW_LIMIT)fail('INVALID_PREVIEW_SIZE','Invalid protected preview.');
  const claim=await repository.claimPhoto({...args,previewBytes:preview.length});
  if(claim?.state!=='finalizing'||claim.photographer_id!==photographerId||claim.gallery_id!==galleryId||
    claim.reservation_id!==reservationId||claim.staging_key!==row.staging_key||claim.final_key!==row.final_key||
    Number(claim.byte_size)!==info.size||claim.content_type!==info.contentType||Number(claim.preview_bytes)!==preview.length)
    fail('RESERVATION_NOT_FINALIZABLE','Finalization claim mismatch.');
  const previewRef=objectRef({category:'gallery',key:previewPathForMedia(photographerId,galleryId,claim.media_id)});
  // Failures after claim retain all reserved bytes. Do not blindly retry or
  // erase possibly committed files. Conditional source copy binds the verified ETag.
  const original=checked(await storage.copy(stage,target,{sourceEtag:info.etag}),info.size,info.contentType);
  const saved=checked(await storage.put(previewRef,preview,{type:'image/webp'}),preview.length,'image/webp');
  const committed=await repository.commitPhoto({...args,fileName:fileName.trim(),size:original.size,type:original.contentType,etag:original.etag,previewBytes:saved.size,previewEtag:saved.etag});
  if(committed?.reservation_id!==reservationId||committed.photographer_id!==photographerId||committed.gallery_id!==galleryId||committed.media_id!==claim.media_id||!['committed_cleanup','completed'].includes(committed.state))
    fail('RESERVATION_NOT_FINALIZABLE','Photo registration result mismatch.');
  return {mediaId:committed.media_id,state:committed.state};
}
