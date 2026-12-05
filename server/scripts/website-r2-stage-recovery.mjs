// Offline website staging cleanup. Stop all writers, disable activation flags,
// allow signed PUT/finalization windows to expire, then verify provider absence.
import {openGalleryRuntimeDiagnosticPool} from '../src/config/galleryRuntimeDb.js';
import {openR2Storage} from '../src/storage/r2Storage.js';
import {objectRef} from '../src/storage/storageContract.js';
import {isUuid} from '../src/services/mediaPreviewPaths.js';
let pool,storage;
const [uploadId,option,...rest]=process.argv.slice(2);
const apply=option==='--apply';
try{
 if(!isUuid(uploadId)||rest.length||(option!==undefined&&!apply))throw Error('INVALID_ARGUMENTS');
 if(process.env.ENABLE_R2_WEBSITE_MEDIA==='true')throw Error('WEBSITE_MEDIA_NOT_PAUSED');
 if(apply&&process.env.LENSFLOW_CONFIRM_WEBSITE_WRITERS_DRAINED!=='1')throw Error('WRITERS_NOT_CONFIRMED_DRAINED');
 pool=await openGalleryRuntimeDiagnosticPool();
 const call=async action=>{
  const r=await pool.query('select subscriptions.website_media_stage_cleanup($1::uuid,$2::text) as result',[uploadId,action]);
  const row=r.rows[0]?.result;
  if(row?.upload_id!==uploadId||!isUuid(row.photographer_id)||row.staging_key!==row.photographer_id+'/staging/website/'+uploadId)throw Error('INVALID_ALLOCATION');
  return row;
 };
 let row=await call('inspect');
 if(apply&&!['completed','cancelled'].includes(row.state)){
  if(row.eligible!==true)throw Error('RESERVATION_NOT_ELIGIBLE');
  const pending=await call('begin');
  if(pending.staging_key!==row.staging_key||!['cleanup','abandoning'].includes(pending.state))throw Error('INVALID_ALLOCATION');
  storage=await openR2Storage();
  const ref=objectRef({category:'staging',key:pending.staging_key});
  try{await storage.remove(ref);}catch(error){if(error?.code!=='OBJECT_NOT_FOUND')throw error;}
  let absent=false;
  try{await storage.head(ref);}catch(error){if(error?.code==='OBJECT_NOT_FOUND')absent=true;else throw error;}
  if(!absent)throw Error('STORAGE_DELETE_UNVERIFIED');
  row=await call('complete');
  if(!['completed','cancelled'].includes(row.state))throw Error('RECONCILIATION_REQUIRED');
 }
 console.log(JSON.stringify({state:row.state,eligible:row.eligible,applied:apply,assetCreated:Boolean(row.asset_id)}));
}catch(error){
 const safe=['INVALID_ARGUMENTS','WEBSITE_MEDIA_NOT_PAUSED','WRITERS_NOT_CONFIRMED_DRAINED','INVALID_ALLOCATION','RESERVATION_NOT_ELIGIBLE','STORAGE_DELETE_UNVERIFIED','RECONCILIATION_REQUIRED','GALLERY_DB_SMOKE_DISABLED'];
 console.error('Website staging cleanup failed: '+(safe.includes(error?.message)?error.message:'RECONCILIATION_REQUIRED'));
 process.exitCode=1;
}finally{storage?.close();if(pool)await pool.end();}
