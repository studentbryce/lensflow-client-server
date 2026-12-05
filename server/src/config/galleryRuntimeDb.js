import {readFile} from 'node:fs/promises';
import {fail} from '../storage/storageContract.js';
let poolPromise;
export function r2GalleryUploadsEnabled(env=process.env){return env.ENABLE_R2_GALLERY_UPLOADS==='true'&&env.ENABLE_R2_GALLERY_PILOT!=='true';}
export function r2GalleryPilotEnabled(env=process.env){
  return env.ENABLE_R2_GALLERY_PILOT==='true'&&env.ENABLE_R2_GALLERY_UPLOADS!=='true'&&env.VERCEL!=='1'&&env.NODE_ENV!=='production'&&env.MEDIA_STORAGE_PROVIDER==='supabase';
}
export async function galleryUploadMode({userId,galleryId,env=process.env,query=queryGalleryLifecycle}){
  const selected=Boolean(galleryId)&&galleryId===env.GALLERY_R2_PILOT_GALLERY_ID;
  if(!selected)return {mode:r2GalleryUploadsEnabled(env)?'full':'legacy'};
  if(!r2GalleryPilotEnabled(env))return {mode:'paused'};
  const result=await query('select subscriptions.gallery_pilot_runtime($1::uuid,$2::uuid) as pilot',[userId,galleryId]);
  const pilot=result?.rows?.[0]?.pilot;
  if(pilot?.enabled!==true||pilot.gallery_id!==galleryId)return {mode:'paused'};
  if(![pilot.limit_bytes,pilot.registered_bytes,pilot.reserved_bytes].every(n=>Number.isSafeInteger(n)&&n>=0)||pilot.limit_bytes<1||pilot.limit_bytes>104857600)
    fail('INVALID_STORAGE_CONFIG','Invalid gallery pilot allocation.');
  return {mode:'pilot',pilot};
}
async function createPool(env){
  const host=env.GALLERY_DB_HOST??'';
  const direct=host==='db.dlkgkjhshybzhydfarhg.supabase.co';
  const pooled=/^aws-[a-z0-9-]+\.pooler\.supabase\.com$/.test(host);
  const port=Number(env.GALLERY_DB_PORT);
  const user=direct?'lensflow_v2_gallery_runtime':'lensflow_v2_gallery_runtime.dlkgkjhshybzhydfarhg';
  if((!direct&&!pooled)||(![5432,6543].includes(port))||(direct&&port!==5432)||
     env.GALLERY_DB_USER!==user||!env.GALLERY_DB_PASSWORD||!env.GALLERY_DB_CA_FILE)
    fail('INVALID_STORAGE_CONFIG','Gallery runtime database connection is not configured.');
  const ca=await readFile(env.GALLERY_DB_CA_FILE,'utf8');
  const {Pool}=await import('pg');
  const pool=new Pool({host,port,user,password:env.GALLERY_DB_PASSWORD,database:'postgres',
    ssl:{ca,rejectUnauthorized:true,servername:host},max:2,connectionTimeoutMillis:5000,idleTimeoutMillis:10000,
    application_name:'lensflow-v2-gallery-runtime'});
  // Prevent an idle socket error from terminating Express; never log raw credentials.
  pool.on('error',()=>{});
  return pool;
}
// A separate opt-in pool for a local read-only connection diagnostic.
// Never changes the application feature flag or exposes an HTTP endpoint.
export async function openGalleryRuntimeDiagnosticPool(env=process.env){
  if(env.LENSFLOW_ENABLE_GALLERY_DB_SMOKE!=='1'||r2GalleryUploadsEnabled(env)||env.ENABLE_R2_GALLERY_PILOT==='true'||env.MEDIA_STORAGE_PROVIDER!=='supabase')
    fail('GALLERY_DB_SMOKE_DISABLED','Enable the local diagnostic only while legacy storage remains active.');
  return createPool(env);
}
// Existing R2 media must remain removable when new uploads are paused.
// Only internal lifecycle services may use this fixed trusted transport.
export async function queryGalleryLifecycle(sql,values){
  if(!poolPromise)poolPromise=createPool(process.env).catch(error=>{poolPromise=undefined;throw error;});
  return (await poolPromise).query(sql,values);
}

export async function queryGalleryRuntime(sql,values){
  if(!r2GalleryUploadsEnabled()&&!r2GalleryPilotEnabled())fail('R2_UPLOADS_DISABLED','R2 gallery uploads are disabled.');
  return queryGalleryLifecycle(sql,values);
}
