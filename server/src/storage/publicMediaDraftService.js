import sharp from 'sharp';
import {createHash} from 'node:crypto';
import {objectRef,fail} from './storageContract.js';
import {boundedPhotoBytes} from './galleryPhotoUploadService.js';

export const PUBLIC_MEDIA_SLOTS=Object.freeze({
  hero:{edge:2400,category:'website'},about:{edge:1600,category:'website'},
  logo:{edge:1024,category:'website'},profile:{edge:1024,category:'website'},
  portfolio:{edge:2400,category:'portfolio'},service:{edge:1600,category:'service'}
});
const TYPES={'image/jpeg':'jpeg','image/png':'png','image/webp':'webp'};
const MAX_INPUT=25*1048576,MAX_DRAFT=5*1048576;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
function checkedSlot(slot){
  if(typeof slot!=='string'||!Object.hasOwn(PUBLIC_MEDIA_SLOTS,slot))fail('INVALID_PUBLIC_MEDIA','Unsupported image slot.');
  return PUBLIC_MEDIA_SLOTS[slot];
}
// Pure normalization, not authorization. Default Sharp output strips embedded
// metadata (including GPS/EXIF); auto-orient before resizing. No animation/SVG.
export async function preparePublicMediaDraft(bytes,{slot,type}){
  const {edge}=checkedSlot(slot);
  if(!Buffer.isBuffer(bytes)||bytes.length<1||bytes.length>MAX_INPUT||!Object.hasOwn(TYPES,type))
    fail('INVALID_PUBLIC_MEDIA','Unsupported image input.');
  let result;
  try{
    const image=sharp(bytes,{limitInputPixels:40000000,failOn:'error'});
    const meta=await image.metadata();
    if(meta.format!==TYPES[type]||(meta.pages??1)!==1||!meta.width||!meta.height)fail('INVALID_PUBLIC_MEDIA','Only single-frame JPEG, PNG and WebP are supported.');
    result=await image.rotate().resize({width:edge,height:edge,fit:'inside',withoutEnlargement:true})
      .webp({quality:85,effort:4}).toBuffer({resolveWithObject:true});
  }catch{fail('INVALID_PUBLIC_MEDIA','Unable to normalize image.');}
  if(!result.data.length||result.data.length>MAX_DRAFT)fail('INVALID_PUBLIC_MEDIA','Normalized image exceeds 5 MiB.');
  return {buffer:result.data,size:result.data.length,type:'image/webp',sha256:sha(result.data),width:result.info.width,height:result.info.height};
}
function draftRef(row,pid){
  if(!UUID.test(pid)||!UUID.test(row?.asset_id??'')||row.photographer_id!==pid)fail('DRAFT_NOT_FOUND','Draft unavailable.');
  checkedSlot(row.slot);
  const key=pid+'/drafts/'+row.slot+'/'+row.asset_id+'.webp';
  if(row.draft_key!==key)fail('INVALID_OBJECT_REF','Invalid private draft key.');
  return objectRef({category:'draft',key});
}
// Internal orchestration only. The authorized caller supplies a verified tenant,
// bounded input bytes and an owner-only repository. No route or credentials.
export async function savePrivatePublicMediaDraft({repository,storage,photographerId,operationKey,slot,bytes,type,authorize}){
  if(storage?.provider!=='r2'||!UUID.test(photographerId)||!UUID.test(operationKey)||typeof authorize!=='function'||await authorize({photographerId,slot})!==true)
    fail('DRAFT_NOT_FOUND','Draft unavailable.');
  const normalized=await preparePublicMediaDraft(bytes,{slot,type});
  const args={photographerId,operationKey,slot,size:normalized.size,sha256:normalized.sha256};
  const allocation=await repository.allocate(args);
  const ref=draftRef(allocation,photographerId);
  if(allocation.slot!==slot||allocation.operation_key!==operationKey||Number(allocation.byte_size)!==normalized.size||allocation.content_sha256!==normalized.sha256)
    fail('RESERVATION_OPERATION_CONFLICT','Draft allocation mismatch.');
  if(allocation.state==='draft')return {assetId:allocation.asset_id,state:'draft'};
  if(allocation.state!=='allocated')fail('DRAFT_NOT_WRITABLE','Draft needs reconciliation.');
  const claim=await repository.claim({photographerId,assetId:allocation.asset_id});
  if(claim?.state!=='writing'||claim.asset_id!==allocation.asset_id||draftRef(claim,photographerId).key!==ref.key||claim.content_sha256!==normalized.sha256||Number(claim.byte_size)!==normalized.size)
    fail('DRAFT_NOT_WRITABLE','Draft claim mismatch.');
  const saved=await storage.put(ref,normalized.buffer,{type:'image/webp'});
  if(saved.size!==normalized.size||saved.contentType!=='image/webp'||!saved.etag)fail('UPLOAD_METADATA_MISMATCH','Draft storage metadata differs.');
  const readback=await boundedPhotoBytes(storage,ref,{size:saved.size,type:saved.contentType,etag:saved.etag});
  if(sha(readback)!==normalized.sha256)fail('UPLOAD_METADATA_MISMATCH','Draft readback differs.');
  const committed=await repository.commit({photographerId,assetId:claim.asset_id,size:saved.size,sha256:normalized.sha256,etag:saved.etag});
  if(committed?.state!=='draft'||committed.asset_id!==claim.asset_id||draftRef(committed,photographerId).key!==ref.key)
    fail('DRAFT_NOT_WRITABLE','Draft registration requires reconciliation.');
  return {assetId:committed.asset_id,state:'draft'};
}
// Offline-only removal, with trusted writer drain and verified HEAD absence.
export async function removePrivatePublicMediaDraft({repository,storage,photographerId,assetId,apply=false,drained=false}){
  if(storage?.provider!=='r2'||!UUID.test(photographerId)||!UUID.test(assetId))fail('DRAFT_NOT_FOUND','Draft unavailable.');
  const call=async action=>{
    const row=await repository.remove({photographerId,assetId,action});
    if(row?.asset_id!==assetId)fail('DRAFT_NOT_FOUND','Draft unavailable.');
    return row;
  };
  const row=await call('inspect');const ref=draftRef(row,photographerId);
  if(!apply||row.state==='deleted')return row;
  if(!drained)fail('DRAFT_CLEANUP_UNVERIFIED','Drain all writers before cleanup.');
  const pending=await call('begin');
  if(draftRef(pending,photographerId).key!==ref.key||!['abandoning','deleting'].includes(pending.state))fail('DRAFT_CLEANUP_UNVERIFIED','Invalid cleanup state.');
  try{await storage.remove(ref);}catch(error){if(error?.code!=='OBJECT_NOT_FOUND')throw error;}
  let absent=false;
  try{await storage.head(ref);}catch(error){if(error?.code==='OBJECT_NOT_FOUND')absent=true;else throw error;}
  if(!absent)fail('STORAGE_DELETE_UNVERIFIED','Draft removal could not be verified.');
  const done=await call('complete');
  if(done.state!=='deleted')fail('DRAFT_CLEANUP_UNVERIFIED','Draft cleanup not committed.');
  return done;
}
