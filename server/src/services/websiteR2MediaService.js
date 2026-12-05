import {queryGalleryLifecycle} from '../config/galleryRuntimeDb.js';
import {openR2Storage} from '../storage/r2Storage.js';
import {objectRef,fail} from '../storage/storageContract.js';
import {boundedPhotoBytes} from '../storage/galleryPhotoUploadService.js';
import {savePrivatePublicMediaDraft} from '../storage/publicMediaDraftService.js';
import {publishPublicMedia} from '../storage/publicMediaPublicationService.js';
import {BookingRequestError} from './bookingCreateService.js';
import {resolvePhotographer} from './photographerBookingFormService.js';
import {randomUUID} from 'node:crypto';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isId=v=>typeof v==='string'&&UUID.test(v);
const isSlot=v=>['hero','about','portfolio','service','logo','profile'].includes(v);
const types=['image/jpeg','image/png','image/webp'];
export function websiteMediaConfigured(pid,env=process.env){
  return isId(pid)&&pid===env.R2_WEBSITE_MEDIA_PHOTOGRAPHER_ID;
}
export function websiteMediaEnabled(pid,env=process.env){
  return websiteMediaConfigured(pid,env)&&env.ENABLE_R2_WEBSITE_MEDIA==='true'&&env.MEDIA_STORAGE_PROVIDER==='supabase'&&env.ENABLE_R2_GALLERY_UPLOADS!=='true'&&env.ENABLE_R2_GALLERY_PILOT!=='true'&&env.VERCEL!=='1'&&env.NODE_ENV!=='production';
}
function runtime(userId,query=queryGalleryLifecycle){
  return async(action,input={})=>{
    const r=await query('select subscriptions.website_media_runtime($1::uuid,$2::text,$3::jsonb) as result',[userId,action,JSON.stringify(input)]);
    if(!r?.rows?.[0]?.result)fail('INVALID_PUBLIC_MEDIA','Website media response unavailable.');
    return r.rows[0].result;
  };
}
export async function websiteMediaMode(pid,userId,{env=process.env,query=queryGalleryLifecycle}={}){
  if(!websiteMediaConfigured(pid,env))return {mode:'legacy'};
  if(!websiteMediaEnabled(pid,env))return {mode:'paused'};
  const status=await runtime(userId,query)('status');
  if(status.photographer_id!==pid||status.eligible!==true||!Array.isArray(status.attachments))return {mode:'paused'};
  return {mode:'r2',attachments:status.attachments};
}
function safeError(error){
  const codes={INVALID_PUBLIC_MEDIA:[400,'Invalid website image request.'],INVALID_UPLOAD_RESERVATION:[400,'Invalid image reservation.'],STORAGE_INVENTORY_UNVERIFIED:[409,'Website media migration has not been activated for this account.'],DRAFT_NOT_FOUND:[404,'Draft image unavailable.'],RESERVATION_NOT_FOUND:[404,'Upload reservation unavailable.'],RESERVATION_OPERATION_CONFLICT:[409,'This upload operation has already been used.'],RESERVATION_EXPIRED:[409,'Upload signing window has expired.'],RESERVATION_NOT_FINALIZABLE:[409,'Upload requires reconciliation.'],DRAFT_NOT_WRITABLE:[409,'Draft requires reconciliation.'],SUBSCRIPTION_QUOTA_EXCEEDED:[409,'Saving this image would exceed your storage allowance.'],STORAGE_PHYSICAL_CAPACITY_EXCEEDED:[409,'Image processing is temporarily at capacity. Retry after storage cleanup.'],OBJECT_NOT_FOUND:[409,'Staged image is not available.'],UPLOAD_METADATA_MISMATCH:[409,'Uploaded image does not match its reservation.'],PUBLICATION_RECONCILIATION_REQUIRED:[409,'A publication requires reconciliation before saving.'],PUBLICATION_TARGET_NOT_VISIBLE:[409,'Publication target is not visible.'],PUBLICATION_STALE:[409,'Website publication changed; refresh before retrying.'],ABOUT_NOT_FOUND:[409,'About section changed; refresh before saving.'],INVALID_REVIEWS:[400,'Only approved reviews can be featured.'],PHOTOGRAPHER_REQUIRED:[403,'Photographer account required.']};
  if(error instanceof BookingRequestError)throw error;
  const code=Object.hasOwn(codes,error?.code)?error.code:Object.hasOwn(codes,error?.message)?error.message:null;
  const [status,message]=code?codes[code]:error?.code==='23505'?[409,'The website slug is already in use.']:[502,'Website media operation could not complete. Refresh to check its status.'];
  throw new BookingRequestError(status,code??'WEBSITE_MEDIA_FAILED',message);
}
async function requireMode(pid,userId){
  if((await websiteMediaMode(pid,userId)).mode!=='r2')throw new BookingRequestError(409,'WEBSITE_MEDIA_PAUSED','R2 website media is not enabled for this account.');
}
function stageRef(row,pid,uploadId){
  if(row?.photographer_id!==pid||row.upload_id!==uploadId||!isId(uploadId)||!isSlot(row.slot)||row.staging_key!==pid+'/staging/website/'+uploadId)fail('RESERVATION_NOT_FOUND','Upload unavailable.');
  return objectRef({category:'staging',key:row.staging_key});
}
async function preview(storage,row,pid,slot,assetId){
  if(row?.photographer_id!==undefined&&row.photographer_id!==pid)fail('DRAFT_NOT_FOUND','Draft unavailable.');
  if(row?.asset_id!==assetId||!isSlot(slot)||!isId(assetId)||row.draft_key!==pid+'/drafts/'+slot+'/'+assetId+'.webp')fail('DRAFT_NOT_FOUND','Draft unavailable.');
  const signed=await storage.signRead(objectRef({category:'draft',key:row.draft_key}),{expiresIn:300});
  return {assetId,previewUrl:signed.url};
}
export async function websiteMediaPresentation(pid,mode){
  if(mode.mode!=='r2')return {mode:mode.mode};
  let storage;
  try{
    storage=await openR2Storage();
    const attachments=await Promise.all(mode.attachments.map(async a=>({slot:a.slot,assetId:a.asset_id,entityId:a.entity_id,publicationId:a.publication_id,publishedAssetId:a.published_asset_id,...await preview(storage,a,pid,a.slot,a.asset_id)})));
    return {mode:'r2',attachments};
  }finally{storage?.close();}
}
export async function beginWebsiteMediaUpload(db,userId,body){
  let storage;
  try{
    const p=await resolvePhotographer(db,userId),pid=p.photographer_id;
    await requireMode(pid,userId);
    if(!body||!isSlot(body.slot)||!isId(body.operationKey)||!types.includes(body.type)||!Number.isSafeInteger(body.size)||body.size<1||body.size>26214400||Object.keys(body).some(k=>!['slot','operationKey','type','size'].includes(k)))fail('INVALID_PUBLIC_MEDIA','Invalid upload.');
    const row=await runtime(userId)('reserve',body);
    const ref=stageRef(row,pid,row.upload_id);
    if(row.slot!==body.slot||row.operation_key!==body.operationKey||Number(row.byte_size)!==body.size||row.content_type!==body.type)fail('RESERVATION_OPERATION_CONFLICT','Upload differs.');
    if(['cleanup','completed'].includes(row.state))return {uploadId:row.upload_id,state:row.state,assetId:row.asset_id};
    if(row.state!=='reserved')fail('RESERVATION_NOT_FINALIZABLE','Upload requires reconciliation.');
    const remaining=Math.floor((Date.parse(row.sign_until)-Date.now())/1000)-5;
    if(!Number.isSafeInteger(remaining)||remaining<1)fail('RESERVATION_EXPIRED','Upload expired.');
    storage=await openR2Storage();
    return {uploadId:row.upload_id,state:row.state,upload:await storage.signUpload(ref,{size:body.size,type:body.type,expiresIn:Math.min(120,remaining)})};
  }catch(error){safeError(error);}finally{storage?.close();}
}
export async function finalizeWebsiteMediaUpload(db,userId,uploadId){
  let storage;
  try{
    const p=await resolvePhotographer(db,userId),pid=p.photographer_id;
    await requireMode(pid,userId);
    if(!isId(uploadId))fail('INVALID_PUBLIC_MEDIA','Invalid upload.');
    const call=runtime(userId),row=await call('get_upload',{uploadId});
    const ref=stageRef(row,pid,uploadId);
    storage=await openR2Storage();
    if(['cleanup','completed'].includes(row.state)){
      const draft=await call('get_draft',{slot:row.slot,assetId:row.asset_id});
      return await preview(storage,draft,pid,row.slot,row.asset_id);
    }
    if(row.state!=='reserved')fail('RESERVATION_NOT_FINALIZABLE','Upload requires reconciliation.');
    const info=await storage.head(ref);
    const bytes=await boundedPhotoBytes(storage,ref,{size:Number(row.byte_size),type:row.content_type,etag:info.etag});
    const claim=await call('claim_upload',{uploadId});
    stageRef(claim,pid,uploadId);
    if(claim.state!=='finalizing'||claim.slot!==row.slot||claim.operation_key!==row.operation_key)fail('RESERVATION_NOT_FINALIZABLE','Upload claim differs.');
    const repository={
      allocate:({size,sha256})=>call('allocate_draft',{uploadId,size,sha256}),
      claim:({assetId})=>call('claim_draft',{uploadId,assetId}),
      commit:({assetId,size,sha256,etag})=>call('commit_draft',{uploadId,assetId,size,sha256,etag})
    };
    const saved=await savePrivatePublicMediaDraft({repository,storage,photographerId:pid,operationKey:row.operation_key,slot:row.slot,bytes,type:row.content_type,authorize:async a=>a.photographerId===pid&&a.slot===row.slot});
    await call('finish_upload',{uploadId,assetId:saved.assetId});
    const draft=await call('get_draft',{slot:row.slot,assetId:saved.assetId});
    return await preview(storage,draft,pid,row.slot,saved.assetId);
  }catch(error){safeError(error);}finally{storage?.close();}
}
// Database save is atomic; derivative creation follows separately. If it
// fails, keep prior published version, report pending, never claim completion.
export async function saveR2Website(pid,userId,body){
  let storage;
  try{
    await requireMode(pid,userId);
    const r=await queryGalleryLifecycle('select subscriptions.save_website_media_runtime($1::uuid,$2::jsonb) as result',[userId,JSON.stringify(body)]);
    const saved=r?.rows?.[0]?.result;
    if(!saved?.profile||saved.profile.photographer_id!==pid)fail('INVALID_PUBLIC_MEDIA','Website save response unavailable.');
    const call=runtime(userId),status=await call('status');
    const pending=[];
    if(body.published){
      for(const a of status.attachments){
        if(a.slot==='about'&&!body.settings.show_about)continue;
        if(a.published_asset_id===a.asset_id)continue;
        try{
          storage??=await openR2Storage();
          const repository={
            begin:({assetId,operationKey,expectedPublicationId,confirm})=>call('begin_publication',{slot:a.slot,assetId,operationKey,expectedPublicationId,confirm}),
            commit:({publicationId,size,sha256,etag})=>call('commit_publication',{slot:a.slot,publicationId,size,sha256,etag})
          };
          await publishPublicMedia({repository,storage,photographerId:pid,assetId:a.asset_id,entityId:a.entity_id,operationKey:randomUUID(),expectedPublicationId:a.publication_id??null,confirm:true,authorize:async x=>x.photographerId===pid&&x.assetId===a.asset_id&&x.entityId===a.entity_id});
        }catch{pending.push(a.slot);}
      }
    }
    return {...saved,publicationPending:pending};
  }catch(error){safeError(error);}finally{storage?.close();}
}
