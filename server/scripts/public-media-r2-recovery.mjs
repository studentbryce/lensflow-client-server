// Offline reconciliation for a single selected tenant. No broad delete/list.
import {openGalleryRuntimeDiagnosticPool} from '../src/config/galleryRuntimeDb.js';
import {openR2Storage} from '../src/storage/r2Storage.js';
import {reconcilePublicMedia} from '../src/storage/publicMediaPublicationService.js';
import {removePrivatePublicMediaDraft} from '../src/storage/publicMediaDraftService.js';
import {isUuid} from '../src/services/mediaPreviewPaths.js';

let pool,storage;
const [kind,id,option,...rest]=process.argv.slice(2);
const apply=option==='--apply';
const pid=process.env.R2_WEBSITE_MEDIA_PHOTOGRAPHER_ID;
try{
 if(!['draft','publication'].includes(kind)||!isUuid(id)||!isUuid(pid)||rest.length||(option!==undefined&&!apply))throw Error('INVALID_ARGUMENTS');
 if(process.env.ENABLE_R2_WEBSITE_MEDIA==='true'||process.env.ENABLE_R2_PUBLIC_DELIVERY==='true')throw Error('PUBLIC_MEDIA_NOT_PAUSED');
 if(process.env.VERCEL==='1'||process.env.NODE_ENV==='production')throw Error('LOCAL_ONLY');
 if(apply&&(process.env.LENSFLOW_CONFIRM_WEBSITE_WRITERS_DRAINED!=='1'||process.env.LENSFLOW_CONFIRM_PUBLIC_DELIVERY_STOPPED!=='1'||process.env.LENSFLOW_CONFIRM_NO_SHARED_MEDIA_CACHE!=='1'))throw Error('OPERATOR_CONFIRMATION_REQUIRED');
 pool=await openGalleryRuntimeDiagnosticPool();
 const call=async action=>{
  const r=await pool.query('select subscriptions.public_media_cleanup_runtime($1::uuid,$2::text,$3::uuid,$4::text) as result',[pid,kind,id,action]);
  const row=r.rows[0]?.result;
  if(row?.photographer_id!==pid||row[kind==='draft'?'asset_id':'publication_id']!==id)throw Error('INVALID_ALLOCATION');
  return row;
 };
 let row=await call('inspect');
 if(apply&&row.state!=='deleted'){
  storage=await openR2Storage();
  if(kind==='draft'){
   row=await removePrivatePublicMediaDraft({repository:{remove:({action})=>call(action)},storage,photographerId:pid,assetId:id,apply:true,drained:true});
  }else{
   row=await reconcilePublicMedia({repository:{cleanup:({action})=>call(action)},storage,photographerId:pid,publicationId:id,apply:true,drained:true,
    // No CDN is configured for this local-only implementation. The operator
    // confirms that all delivery processes have stopped (destroying their
    // in-memory caches) and no shared cache/domain exists. The service has
    // already verified R2 HEAD absence. This is not a CDN purge mechanism.
    verifyCacheWithdrawal:async()=>process.env.LENSFLOW_CONFIRM_PUBLIC_DELIVERY_STOPPED==='1'&&process.env.LENSFLOW_CONFIRM_NO_SHARED_MEDIA_CACHE==='1'});
  }
 }
 console.log(JSON.stringify({kind,state:row.state,applied:apply}));
}catch(error){
 const safe=['INVALID_ARGUMENTS','PUBLIC_MEDIA_NOT_PAUSED','LOCAL_ONLY','OPERATOR_CONFIRMATION_REQUIRED','INVALID_ALLOCATION','PUBLICATION_STILL_LIVE','DRAFT_ATTACHED','DRAFT_PUBLICATION_EXISTS','DRAFT_STAGE_CLEANUP_REQUIRED','STORAGE_DELETE_UNVERIFIED','PUBLICATION_CACHE_UNVERIFIED','GALLERY_DB_SMOKE_DISABLED'];
 const code=safe.includes(error?.code)?error.code:safe.includes(error?.message)?error.message:'RECONCILIATION_REQUIRED';
 console.error('Public media cleanup failed: '+code);process.exitCode=1;
}finally{storage?.close();if(pool)await pool.end();}
