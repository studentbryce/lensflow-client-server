// Offline V2 operator utility. Never called from browser or HTTP routes.
// Inspect is the default. Apply requires explicit confirmation that all
// upload/copy writers and in-flight provider requests are drained.
import {openGalleryRuntimeDiagnosticPool} from '../src/config/galleryRuntimeDb.js';
import {openR2Storage} from '../src/storage/r2Storage.js';
import {recoverR2GalleryReservation,deleteR2GalleryMedia} from '../src/storage/galleryMediaLifecycle.js';
import {isUuid} from '../src/services/mediaPreviewPaths.js';
let pool,storage;
const [mode,...args]=process.argv.slice(2);
const apply=args.at(-1)==='--apply';
if(apply)args.pop();
try{
  if(!['reservation','preview','deletion'].includes(mode)||args.length!==(mode==='deletion'?3:1)||!args.every(isUuid))
    throw new Error('INVALID_ARGUMENTS');
  if(mode==='deletion'&&!apply)throw new Error('DELETION_RETRY_REQUIRES_APPLY');
  if(apply&&process.env.LENSFLOW_CONFIRM_GALLERY_WRITERS_DRAINED!=='1')
    throw new Error('WRITERS_NOT_CONFIRMED_DRAINED');
  pool=await openGalleryRuntimeDiagnosticPool();
  const query=(sql,values)=>pool.query(sql,values);
  if(apply)storage=await openR2Storage();
  if(mode!=='deletion'){
    const row=await recoverR2GalleryReservation({query,storage,reservationId:args[0],apply,drained:apply,kind:mode});
    console.log(JSON.stringify({state:row.state,eligible:row.eligible,objectCount:row.paths.length,applied:apply}));
  }else{
    // Explicit operator-authorized deletion or retry. Use only the verified
    // user, gallery and media IDs for a requested removal.
    await deleteR2GalleryMedia({query,storage,userId:args[0],galleryId:args[1],mediaId:args[2]});
    console.log('PASS: gallery media deletion completed.');
  }
}catch(error){
  const safe=['INVALID_ARGUMENTS','DELETION_RETRY_REQUIRES_APPLY','WRITERS_NOT_CONFIRMED_DRAINED','RESERVATION_CLEANUP_UNVERIFIED','STORAGE_DELETE_UNVERIFIED','RESERVATION_NOT_FOUND','GALLERY_DB_SMOKE_DISABLED'];
  console.error('Gallery recovery failed: '+(safe.includes(error?.code)?error.code:safe.includes(error?.message)?error.message:'RECONCILIATION_REQUIRED'));
  process.exitCode=1;
}finally{storage?.close();if(pool)await pool.end();}
