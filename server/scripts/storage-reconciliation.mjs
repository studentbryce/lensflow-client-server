// Local maintenance batch; default is status only. All writers must remain
// drained until the scope is disabled, including other deployments.
import {openGalleryRuntimeDiagnosticPool} from '../src/config/galleryRuntimeDb.js';
import {openR2Storage} from '../src/storage/r2Storage.js';
import {createReconciliationRepository,runStorageReconciliation} from '../src/storage/storageReconciliationWorker.js';
const pid=process.env.R2_WEBSITE_MEDIA_PHOTOGRAPHER_ID;
let pool,storage;
try{
 const args=process.argv.slice(2),apply=args.includes('--apply'),mode=args.includes('--online')?'online':'maintenance';
 if(args.some(a=>!['--apply','--online'].includes(a))||new Set(args).size!==args.length)throw Error('INVALID_ARGUMENTS');
 if(process.env.VERCEL==='1'||process.env.NODE_ENV==='production')throw Error('MAINTENANCE_REQUIRED');
 if(mode==='maintenance'&&(process.env.ENABLE_R2_WEBSITE_MEDIA==='true'||process.env.ENABLE_R2_PUBLIC_DELIVERY==='true'||(apply&&process.env.LENSFLOW_CONFIRM_RECONCILIATION_WRITERS_DRAINED!=='1')))throw Error('MAINTENANCE_REQUIRED');
 if(apply&&process.env.LENSFLOW_CONFIRM_NO_SHARED_MEDIA_CACHE!=='1')throw Error('MAINTENANCE_REQUIRED');
 pool=await openGalleryRuntimeDiagnosticPool();
 const repository=createReconciliationRepository((sql,args)=>pool.query(sql,args),{mode});
 console.log(JSON.stringify({mode,before:await repository.status(pid)}));
 if(apply){
  storage=await openR2Storage();
  const ref=o=>({category:o.bucket==='lensflow-v2-public-media'?'website':'gallery',key:o.key});
  const provider={head:async o=>{try{return await storage.head(ref(o));}catch(e){if(e?.code==='OBJECT_NOT_FOUND')return null;throw e;}},remove:o=>storage.remove(ref(o))};
  const result=await runStorageReconciliation({repository,provider,photographerId:pid,mode});
  console.log(JSON.stringify({result,after:await repository.status(pid)}));
  if(result.retry||result.uncertain)process.exitCode=1;
 }
}catch(e){console.error('Storage reconciliation failed: '+(['INVALID_ARGUMENTS','MAINTENANCE_REQUIRED','RECONCILIATION_SCOPE_DISABLED','GALLERY_DB_SMOKE_DISABLED'].includes(e?.message)?e.message:'RECONCILIATION_REQUIRED'));process.exitCode=1;}
finally{storage?.close();if(pool)await pool.end();}
