import {randomUUID} from 'node:crypto';
import {queryGalleryLifecycle} from '../config/galleryRuntimeDb.js';
import {openR2Storage} from '../storage/r2Storage.js';
import {publishPublicMedia} from '../storage/publicMediaPublicationService.js';
import {websiteMediaMode,websiteMediaEnabled} from './websiteR2MediaService.js';
import {BookingRequestError} from './bookingCreateService.js';
import {isUuid} from './mediaPreviewPaths.js';
import {resolvePhotographer} from './photographerBookingFormService.js';

const slots=['service','logo','profile'];
const fail=(status,code,message)=>{throw new BookingRequestError(status,code,message);};
function safeError(error){
 if(error instanceof BookingRequestError)throw error;
 const errors={DRAFT_NOT_FOUND:[404,'Image draft unavailable.'],SERVICE_NOT_FOUND:[404,'Service not found.'],STORAGE_INVENTORY_UNVERIFIED:[409,'Storage migration is not approved.'],SUBSCRIPTION_QUOTA_EXCEEDED:[409,'Subscription resource limit reached.'],STORAGE_PHYSICAL_CAPACITY_EXCEEDED:[409,'Image processing is temporarily at capacity. Retry after storage cleanup.'],PUBLICATION_CONFIRMATION_REQUIRED:[400,'Confirm image publication.'],PUBLICATION_RECONCILIATION_REQUIRED:[409,'An image publication requires reconciliation.'],INVALID_DEPOSIT:[400,'Deposit cannot exceed price.'],INVALID_PUBLIC_MEDIA:[400,'Invalid image selection.']};
 const code=Object.hasOwn(errors,error?.message)?error.message:Object.hasOwn(errors,error?.code)?error.code:'BUSINESS_MEDIA_FAILED';
 const [status,message]=errors[code]??[502,'Business media operation could not complete. Refresh to check its status.'];
 fail(status,code,message);
}
function runtime(userId,query=queryGalleryLifecycle){
 return async(action,input={})=>{
  const r=await query('select subscriptions.business_media_runtime($1::uuid,$2::text,$3::jsonb) as result',[userId,action,JSON.stringify(input)]);
  if(r?.rows?.[0]?.result==null)fail(502,'BUSINESS_MEDIA_FAILED','Business media response unavailable.');
  return r.rows[0].result;
 };
}
async function requireMode(pid,userId){
 if((await websiteMediaMode(pid,userId)).mode!=='r2')fail(409,'WEBSITE_MEDIA_PAUSED','Business media migration is paused.');
}
export function validateBusinessMediaSelection(body){
 if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!['slot','assetId','confirm'].includes(k))||!['logo','profile'].includes(body.slot)||!Object.hasOwn(body,'assetId')||(body.assetId!==null&&!isUuid(body.assetId))||typeof body.confirm!=='boolean')
  fail(400,'INVALID_PUBLIC_MEDIA','Invalid branding image selection.');
 return {slot:body.slot,assetId:body.assetId,confirm:body.confirm};
}
export function businessDraftKey(pid,row){
 if(!isUuid(pid)||!isUuid(row?.asset_id)||!isUuid(row.entity_id)||!slots.includes(row.slot)||(row.slot!=='service'&&row.entity_id!==pid)||row.draft_key!==pid+'/drafts/'+row.slot+'/'+row.asset_id+'.webp')
  fail(404,'DRAFT_NOT_FOUND','Image draft unavailable.');
 return row.draft_key;
}
async function presentRows(pid,userId,{filter=()=>true}={}){
 let storage;
 try{
  const rows=await runtime(userId)('list');
  const result=[];
  for(const row of rows.filter(filter)){
   const key=businessDraftKey(pid,row);
   storage??=await openR2Storage();
   const signed=await storage.signRead({category:'draft',key},{expiresIn:300});
   result.push({slot:row.slot,entityId:row.entity_id,assetId:row.asset_id,previewUrl:signed.url,approved:row.approved,publicationPending:row.approved&&row.published_asset_id!==row.asset_id});
  }
  return result;
 }finally{storage?.close();}
}
export async function presentBusinessServices(pid,userId,rows,mode){
 if(mode==='legacy')return rows;
 if(mode!=='r2')return rows.map(row=>({...row,r2Mode:mode}));
 const attachments=await presentRows(pid,userId,{filter:a=>a.slot==='service'});
 const byId=new Map(attachments.map(a=>[a.entityId,a]));
 return rows.map(row=>({...row,r2Mode:mode,...(byId.has(row.service_id)?{image_url:byId.get(row.service_id).previewUrl,imageAssetId:byId.get(row.service_id).assetId,publicationPending:byId.get(row.service_id).publicationPending}:{})}));
}
export async function getBusinessBranding(db,userId){
 try{
  const p=await resolvePhotographer(db,userId),pid=p.photographer_id;
  const mode=await websiteMediaMode(pid,userId);
  if(mode.mode!=='r2')return {mode:mode.mode};
  return {mode:'r2',attachments:await presentRows(pid,userId,{filter:a=>a.slot!=='service'})};
 }catch(error){safeError(error);}
}
export async function prepareBusinessPublications(pid,userId,{slot=null,entityId=null}={}){
 let storage;const pending=[];
 try{
  const call=runtime(userId),rows=await call('list');
  for(const a of rows){
   if((slot&&a.slot!==slot)||(entityId&&a.entity_id!==entityId)||!a.eligible||!a.approved||a.published_asset_id===a.asset_id)continue;
   try{
    businessDraftKey(pid,a);
    storage??=await openR2Storage();
    const repository={
     begin:({assetId,operationKey,expectedPublicationId,confirm})=>call('begin_publication',{slot:a.slot,entityId:a.entity_id,assetId,operationKey,expectedPublicationId,confirm}),
     commit:({publicationId,size,sha256,etag})=>call('commit_publication',{slot:a.slot,entityId:a.entity_id,publicationId,size,sha256,etag})
    };
    await publishPublicMedia({repository,storage,photographerId:pid,assetId:a.asset_id,entityId:a.entity_id,operationKey:randomUUID(),expectedPublicationId:a.publication_id??null,confirm:true,authorize:async x=>x.photographerId===pid&&x.assetId===a.asset_id&&x.entityId===a.entity_id});
   }catch{pending.push(a.slot);}
  }
  return pending;
 }finally{storage?.close();}
}
export async function saveBusinessBranding(db,userId,body){
 try{
  const selected=validateBusinessMediaSelection(body),p=await resolvePhotographer(db,userId),pid=p.photographer_id;
  await requireMode(pid,userId);
  await runtime(userId)('save_brand',selected);
  const pending=await prepareBusinessPublications(pid,userId,{slot:selected.slot,entityId:pid});
  return {mode:'r2',attachments:await presentRows(pid,userId,{filter:a=>a.slot!=='service'}),publicationPending:pending.length>0};
 }catch(error){safeError(error);}
}
export async function saveR2Service(pid,userId,serviceId,changes,selection){
 try{
  await requireMode(pid,userId);
  if(serviceId!==null&&!isUuid(serviceId))fail(400,'INVALID_SERVICE_ID','Invalid service.');
  if(Object.hasOwn(selection,'image_asset_id')&&selection.image_asset_id!==null&&!isUuid(selection.image_asset_id))fail(400,'INVALID_PUBLIC_MEDIA','Invalid service image.');
  if(Object.hasOwn(selection,'confirm')&&typeof selection.confirm!=='boolean')fail(400,'INVALID_PUBLIC_MEDIA','Invalid image approval.');
  const item=await runtime(userId)('save_service',{slot:'service',entityId:serviceId,changes,...(Object.hasOwn(selection,'image_asset_id')?{assetId:selection.image_asset_id}:{}),confirm:selection.confirm===true});
  // A committed business record must not be reported as an uncommitted save
  // if publication or signing subsequently fails.
  let pending=false,view={...item,r2Mode:'r2'};
  try{pending=(await prepareBusinessPublications(pid,userId,{slot:'service',entityId:item.service_id})).length>0;}catch{pending=true;}
  try{[view]=await presentBusinessServices(pid,userId,[item],'r2');}catch{pending=true;}
  return {...view,publicationPending:pending||Boolean(view.publicationPending)};
 }catch(error){safeError(error);}
}
export function serviceDerivativeKey(pid,row){
 if(!isUuid(pid)||!isUuid(row?.service_id)||!isUuid(row.publication_id)||row.key!==pid+'/published/service/'+row.service_id+'/'+row.publication_id+'.webp')return null;
 return row.key;
}
// Called only after the existing RLS-bound client booking options lookup.
// Independent SQL rechecks the client relationship and active approved service.
export async function presentClientServiceMedia(userId,pid,services,{env=process.env,query=queryGalleryLifecycle,openStorage=openR2Storage}={}){
 if(!websiteMediaEnabled(pid,env)||!services.length)return services;
 let storage;
 try{
  const r=await query('select subscriptions.client_service_media_runtime($1::uuid,$2::uuid) as result',[userId,pid]);
  const rows=r?.rows?.[0]?.result;
  if(!Array.isArray(rows))return services;
  const map=new Map(rows.map(row=>[row.service_id,row]));
  const result=[];
  for(const service of services){
   const key=serviceDerivativeKey(pid,map.get(service.service_id));
   if(!key){result.push(service);continue;}
   try{
    storage??=await openStorage();
    const signed=await storage.signRead({category:'service',key},{expiresIn:300});
    result.push({...service,image_url:signed.url});
   }catch{result.push(service);}
  }
  return result;
 }catch{return services;}finally{storage?.close();}
}
