import {createHash} from 'node:crypto';
import {queryGalleryLifecycle} from '../config/galleryRuntimeDb.js';
import {openR2Storage} from '../storage/r2Storage.js';
import {boundedPhotoBytes} from '../storage/galleryPhotoUploadService.js';
import {websiteMediaEnabled} from './websiteR2MediaService.js';
import {isUuid} from './mediaPreviewPaths.js';

const SLOTS=Object.freeze({hero:'website',about:'website',logo:'website',profile:'website',portfolio:'portfolio',service:'service'});
const SLUG=/^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const validSlug=s=>typeof s==='string'&&s.length<=100&&SLUG.test(s);
const maxObject=5*1048576;
const unavailable=()=>Object.assign(new Error('Public image unavailable.'),{code:'PUBLIC_IMAGE_UNAVAILABLE'});
export function publicMediaEnabled(pid,env=process.env){
 return env.ENABLE_R2_PUBLIC_DELIVERY==='true'&&websiteMediaEnabled(pid,env);
}
export function checkedPublicDerivative(row,pid,publicationId=row?.publication_id){
 if(!isUuid(pid)||!isUuid(publicationId)||row?.photographer_id!==pid||row.publication_id!==publicationId||!isUuid(row.entity_id)||!Object.hasOwn(SLOTS,row.slot))return null;
 if(['logo','profile'].includes(row.slot)&&row.entity_id!==pid)return null;
 const key=pid+'/published/'+row.slot+'/'+row.entity_id+'/'+publicationId+'.webp';
 const size=Number(row.byte_size);
 if(row.public_key!==key||!Number.isSafeInteger(size)||size<1||size>maxObject||typeof row.content_sha256!=='string'||!/^[0-9a-f]{64}$/.test(row.content_sha256)||typeof row.etag!=='string'||!row.etag||row.etag.length>255||/[\r\n]/.test(row.etag))return null;
 return {ref:{category:SLOTS[row.slot],key},size,sha256:row.content_sha256,etag:row.etag,slot:row.slot,entityId:row.entity_id,publicationId};
}
async function lookup(pid,slug,id,query){
 const r=await query('select subscriptions.public_website_media_runtime($1::uuid,$2::text,$3::uuid) as result',[pid,slug,id]);
 if(!Array.isArray(r?.rows?.[0]?.result))throw unavailable();
 return r.rows[0].result;
}
function publicUrl(slug,id){return '/api/public/websites/'+encodeURIComponent(slug)+'/media/'+id;}
// No authorization decisions are cached. The public website response only
// contains same-origin version URLs, never R2 keys, private URLs or signatures.
export async function loadPublicMediaIndex(pid,slug,{env=process.env,query=queryGalleryLifecycle}={}){
 if(!publicMediaEnabled(pid,env)||!validSlug(slug))return [];
 const rows=await lookup(pid,slug,null,query);
 return rows.map(row=>checkedPublicDerivative(row,pid)).filter(Boolean).map(row=>({slot:row.slot,entityId:row.entityId,url:publicUrl(slug,row.publicationId)}));
}
export function overlayPublicMedia(site,index,r2Portfolio=[]){
 const find=(slot,entity)=>index.find(x=>x.slot===slot&&(entity===undefined||x.entityId===entity))?.url;
 const profile={...site.profile};
 const logo=find('logo',profile.photographer_id),photo=find('profile',profile.photographer_id);
 if(logo)profile.logo_url=logo;
 if(photo)profile.profile_image_url=photo;
 const hero=find('hero');
 const settings={...site.settings,...(hero?{hero_image_url:hero}:{})};
 const about=site.about.map(a=>{const url=find('about',a.content_id);return url?{...a,image_url:url}:a;});
 const services=site.services.map(s=>{const url=find('service',s.service_id);return url?{...s,image_url:url}:s;});
 const approved=r2Portfolio.flatMap(({storage_provider,display_order,...item})=>{
  const url=find('portfolio',item.portfolio_id);
  return storage_provider==='r2'&&url?[{item:{...item,media_url:url,thumbnail_url:url},order:display_order}]:[];
 });
 // Legacy ordering stays intact. In selected mode both providers are queried
 // together by the caller; display_order is used before projection.
 return {...site,profile,settings,about,services,portfolio:approved.length?[
 ...site.portfolio.map(({display_order,...item},i)=>({item,order:display_order??i})),...approved
 ].sort((a,b)=>a.order-b.order).map(x=>x.item):site.portfolio.map(row=>{const item={...row};delete item.display_order;return item;})};
}
// Byte-only, bounded, process-local LRU. Cache keys include immutable version,
// exact ETag and hash. The caller must recheck database eligibility even on hits.
export function createPublicByteCache({maxBytes=32*1048576,maxEntries=128,ttlMs=60000,maxPending=4,now=Date.now}={}){
 const entries=new Map(),pending=new Map();let used=0;
 const drop=key=>{const entry=entries.get(key);if(entry){used-=entry.bytes.length;entries.delete(key);}};
 return {
  async get(key,load){
   const current=entries.get(key);
   if(current&&current.until>now()){entries.delete(key);entries.set(key,current);return {bytes:current.bytes,hit:true};}
   drop(key);
   if(pending.has(key))return {bytes:await pending.get(key),hit:true};
   if(pending.size>=maxPending)throw unavailable();
   const task=(async()=>{
    const bytes=await load();
    if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>maxObject)throw unavailable();
    if(bytes.length<=maxBytes&&maxEntries>0&&ttlMs>0){
     while(entries.size&&(used+bytes.length>maxBytes||entries.size>=maxEntries))drop(entries.keys().next().value);
     entries.set(key,{bytes,until:now()+ttlMs});used+=bytes.length;
    }
    return bytes;
   })();
   pending.set(key,task);
   try{return {bytes:await task,hit:false};}finally{pending.delete(key);}
  }
 };
}
const cache=createPublicByteCache();
export async function readPublicWebsiteImage(slug,publicationId,{env=process.env,query=queryGalleryLifecycle,openStorage=openR2Storage,byteCache=cache}={}){
 const pid=env.R2_WEBSITE_MEDIA_PHOTOGRAPHER_ID;
 if(!publicMediaEnabled(pid,env)||!validSlug(slug)||!isUuid(publicationId))return null;
 const rows=await lookup(pid,slug,publicationId,query);
 if(rows.length!==1)return null;
 const row=checkedPublicDerivative(rows[0],pid,publicationId);
 if(!row)return null;
 const key=JSON.stringify([row.ref.key,row.etag,row.sha256,row.size]);
 const result=await byteCache.get(key,async()=>{
  const storage=await openStorage();
  try{
   const bytes=await boundedPhotoBytes(storage,row.ref,{size:row.size,type:'image/webp',etag:row.etag});
   if(createHash('sha256').update(bytes).digest('hex')!==row.sha256)throw unavailable();
   return bytes;
  }finally{storage.close();}
 });
 // Recheck after the read: withdrawal during a slow fetch must not turn a
 // previously eligible request into a stale delivery. No distributed lock
 // is held across HTTP transmission; already delivered bytes cannot be revoked.
 const fresh=await lookup(pid,slug,publicationId,query);
 const next=fresh.length===1?checkedPublicDerivative(fresh[0],pid,publicationId):null;
 if(!next||JSON.stringify([next.ref.key,next.etag,next.sha256,next.size])!==key)return null;
 return result;
}
