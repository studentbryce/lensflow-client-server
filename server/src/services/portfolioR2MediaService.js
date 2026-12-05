import {randomUUID} from 'node:crypto';
import {queryGalleryLifecycle} from '../config/galleryRuntimeDb.js';
import {openR2Storage} from '../storage/r2Storage.js';
import {boundedPhotoBytes} from '../storage/galleryPhotoUploadService.js';
import {savePrivatePublicMediaDraft} from '../storage/publicMediaDraftService.js';
import {publishPublicMedia} from '../storage/publicMediaPublicationService.js';
import {signAuthorizedGalleryAsset} from '../storage/galleryMediaDelivery.js';
import {originalPathIsValid,isUuid} from './mediaPreviewPaths.js';
import {resolvePhotographer} from './photographerBookingFormService.js';
import {websiteMediaMode} from './websiteR2MediaService.js';
import {BookingRequestError} from './bookingCreateService.js';

const LIMIT=25*1048576;
const TYPES=['image/jpeg','image/png','image/webp'];
const fail=(status,code,message)=>{throw new BookingRequestError(status,code,message);};
const denied=()=>fail(409,'WEBSITE_MEDIA_PAUSED','Portfolio storage migration is paused.');
const fields=(body,keys)=>{if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!keys.includes(k)))fail(400,'INVALID_FIELDS','Invalid portfolio request.');};
function safeError(error){
 if(error instanceof BookingRequestError)throw error;
 const codes={INVALID_SOURCE:[400,'Source photograph is unavailable or unsupported.'],INVALID_PORTFOLIO:[400,'Invalid portfolio item.'],DRAFT_NOT_FOUND:[404,'Portfolio draft is unavailable.'],PORTFOLIO_NOT_FOUND:[404,'Portfolio item not found.'],SUBSCRIPTION_QUOTA_EXCEEDED:[409,'Subscription storage or portfolio limit reached.'],STORAGE_PHYSICAL_CAPACITY_EXCEEDED:[409,'Image processing is temporarily at capacity. Retry after storage cleanup.'],STORAGE_INVENTORY_UNVERIFIED:[409,'Storage migration is not approved.'],RESERVATION_OPERATION_CONFLICT:[409,'Upload operation already used.'],DRAFT_NOT_WRITABLE:[409,'Draft requires reconciliation.'],PUBLICATION_RECONCILIATION_REQUIRED:[409,'Publication requires reconciliation.'],PUBLICATION_STALE:[409,'Publication changed; refresh before retrying.'],INVALID_PUBLIC_MEDIA:[415,'Unable to process this image.'],UPLOAD_METADATA_MISMATCH:[409,'Source image differs from its recorded metadata.']};
 const code=Object.hasOwn(codes,error?.code)?error.code:Object.hasOwn(codes,error?.message)?error.message:'PORTFOLIO_MEDIA_FAILED';
 const [status,message]=codes[code]??[502,'Portfolio operation could not complete. Refresh to check its status.'];
 fail(status,code,message);
}
function runtime(userId,query=queryGalleryLifecycle){
 return async(action,input={})=>{
  const r=await query('select subscriptions.portfolio_media_runtime($1::uuid,$2::text,$3::jsonb) as result',[userId,action,JSON.stringify(input)]);
  if(r?.rows?.[0]?.result==null)fail(502,'PORTFOLIO_MEDIA_FAILED','Portfolio response unavailable.');
  return r.rows[0].result;
 };
}
async function enabled(pid,userId){if((await websiteMediaMode(pid,userId)).mode!=='r2')denied();}
export function validatePortfolioSource(row,pid,sourceId){
 if(!row||row.photographer_id!==pid||row.media_id!==sourceId||!isUuid(row.gallery_id)||!originalPathIsValid(row.storage_path,pid,row.gallery_id)||!TYPES.includes(row.mime_type)||!Number.isSafeInteger(Number(row.file_size))||Number(row.file_size)<1||Number(row.file_size)>LIMIT||!['r2','supabase'].includes(row.storage_provider)||(row.storage_provider==='r2'&&!row.etag))
  fail(400,'INVALID_SOURCE','Source photograph unavailable.');
 return row;
}
async function readLegacySource(db,row){
 const {data,error}=await db.storage.from('client-media').createSignedUrl(row.storage_path,60);
 if(error||!data?.signedUrl)fail(400,'INVALID_SOURCE','Source photograph unavailable.');
 const response=await fetch(data.signedUrl,{redirect:'error',signal:AbortSignal.timeout(30000)});
 if(!response.ok||!response.body)fail(400,'INVALID_SOURCE','Source photograph unavailable.');
 const expected=Number(row.file_size),chunks=[];let total=0;
 try{
  for await(const part of response.body){
   const b=Buffer.from(part);total+=b.length;
   if(total>expected||total>LIMIT)fail(409,'UPLOAD_METADATA_MISMATCH','Source photograph size differs.');
   chunks.push(b);
  }
 }finally{await response.body.cancel().catch(()=>{});}
 if(total!==expected)fail(409,'UPLOAD_METADATA_MISMATCH','Source photograph size differs.');
 return Buffer.concat(chunks,total);
}
async function signDraft(storage,pid,assetId,key){
 if(!isUuid(assetId)||key!==pid+'/drafts/portfolio/'+assetId+'.webp')fail(404,'DRAFT_NOT_FOUND','Portfolio draft unavailable.');
 const signed=await storage.signRead({category:'draft',key},{expiresIn:300});
 return signed.url;
}
export async function importPortfolioDraft(db,userId,body){
 let storage;
 try{
  fields(body,['sourceMediaId','operationKey','confirm']);
  if(!isUuid(body.sourceMediaId)||!isUuid(body.operationKey)||body.confirm!==true)fail(400,'INVALID_SOURCE','Confirm permission to use this photograph.');
  const p=await resolvePhotographer(db,userId),pid=p.photographer_id;
  await enabled(pid,userId);
  const call=runtime(userId),context={sourceMediaId:body.sourceMediaId,operationKey:body.operationKey,confirm:true};
  const row=validatePortfolioSource(await call('source',context),pid,body.sourceMediaId);
  storage=await openR2Storage();
  const bytes=row.storage_provider==='r2'?await boundedPhotoBytes(storage,{category:'gallery',key:row.storage_path},{size:Number(row.file_size),type:row.mime_type,etag:row.etag}):await readLegacySource(db,row);
  const repository={
   allocate:({size,sha256})=>call('import_allocate',{...context,size,sha256}),
   claim:({assetId})=>call('import_claim',{...context,assetId}),
   commit:({assetId,size,sha256,etag})=>call('import_commit',{...context,assetId,size,sha256,etag})
  };
  const draft=await savePrivatePublicMediaDraft({repository,storage,photographerId:pid,operationKey:body.operationKey,slot:'portfolio',bytes,type:row.mime_type,authorize:async a=>a.photographerId===pid&&a.slot==='portfolio'});
  return {assetId:draft.assetId,previewUrl:await signDraft(storage,pid,draft.assetId,pid+'/drafts/portfolio/'+draft.assetId+'.webp')};
 }catch(error){safeError(error);}finally{storage?.close();}
}
export async function portfolioSourceOptions(db,pid,galleries,media){
 const map=new Map(galleries.map(g=>[g.gallery_id,{...g,photographer_id:pid}]));
 return Promise.all(media.filter(m=>map.has(m.gallery_id)&&TYPES.includes(m.mime_type)&&Number(m.file_size)>0&&Number(m.file_size)<=LIMIT).map(async m=>{
  const path=m.thumbnail_path||m.storage_path;
  const preview_url=await signAuthorizedGalleryAsset(db,m,map.get(m.gallery_id),{path,expiresIn:300})||await signAuthorizedGalleryAsset(db,m,map.get(m.gallery_id),{path:m.storage_path,expiresIn:60});
  return {media_id:m.media_id,gallery_id:m.gallery_id,file_name:m.file_name,file_size:m.file_size,mime_type:m.mime_type,storage_provider:m.storage_provider,preview_url};
 }));
}
export async function presentR2Portfolio(pid,userId,items,mode){
 if(mode!=='r2')return items;
 let storage;
 try{
  const rows=await runtime(userId)('list');
  const map=new Map(rows.map(r=>[r.portfolio_id,r]));
  const result=[];
  for(const i of items){
   if(i.storage_provider!=='r2'){result.push(i);continue;}
   const a=map.get(i.portfolio_id);
   if(!a){result.push({...i,publicationPending:true});continue;}
   storage??=await openR2Storage();
   result.push({...i,preview_url:await signDraft(storage,pid,a.asset_id,a.draft_key),publicationPending:i.published&&!a.publication_id,publicationVisible:Boolean(a.visible&&a.publication_id)});
  }
  return result;
 }finally{storage?.close();}
}
export async function preparePortfolioPublications(pid,userId,onlyId=null){
 let storage;const pending=[];
 try{
  const call=runtime(userId),rows=await call('list');
  for(const a of rows){
   if((onlyId&&a.portfolio_id!==onlyId)||!a.visible||a.publication_id)continue;
   try{
    storage??=await openR2Storage();
    const repository={
     begin:({assetId,operationKey,expectedPublicationId,confirm})=>call('begin_publication',{portfolioId:a.portfolio_id,assetId,operationKey,expectedPublicationId,confirm}),
     commit:({publicationId,size,sha256,etag})=>call('commit_publication',{portfolioId:a.portfolio_id,publicationId,size,sha256,etag})
    };
    await publishPublicMedia({repository,storage,photographerId:pid,assetId:a.asset_id,entityId:a.portfolio_id,operationKey:randomUUID(),confirm:true,authorize:async x=>x.photographerId===pid&&x.assetId===a.asset_id&&x.entityId===a.portfolio_id});
   }catch{pending.push(a.portfolio_id);}
  }
  return pending;
 }finally{storage?.close();}
}
export async function createR2Portfolio(pid,userId,body){
 try{
  await enabled(pid,userId);
  fields(body,['assetId','title','description','category','published','confirm']);
  if(!isUuid(body.assetId)||typeof body.title!=='string'||!body.title.trim()||body.title.length>150||typeof body.published!=='boolean'||(body.published&&body.confirm!==true)||[ ['description',5000],['category',100] ].some(([k,n])=>body[k]!=null&&(typeof body[k]!=='string'||body[k].length>n)))fail(400,'INVALID_PORTFOLIO','Invalid portfolio item or publication approval.');
  const item=await runtime(userId)('create',{assetId:body.assetId,title:body.title.trim(),description:body.description?.trim()||null,category:body.category?.trim()||null,published:body.published});
  const pending=body.published?await preparePortfolioPublications(pid,userId,item.portfolio_id):[];
  return {...item,publicationPending:pending.length>0};
 }catch(error){safeError(error);}
}
export async function updateR2Portfolio(pid,userId,itemId,body){
 try{
  await enabled(pid,userId);fields(body,['published','confirm']);
  if(typeof body.published!=='boolean'||(body.published&&body.confirm!==true))fail(400,'INVALID_PORTFOLIO','Confirm publication.');
  const item=await runtime(userId)('update',{portfolioId:itemId,published:body.published});
  const pending=body.published?await preparePortfolioPublications(pid,userId,itemId):[];
  return {...item,publicationPending:pending.length>0};
 }catch(error){safeError(error);}
}
export async function deleteR2Portfolio(pid,userId,itemId){
 try{await enabled(pid,userId);return await runtime(userId)('delete',{portfolioId:itemId});}catch(error){safeError(error);}
}
