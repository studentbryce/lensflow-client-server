import {fail,objectRef} from './storageContract.js';

// R2 DELETE is idempotent. Release accounting only on a subsequent
// successful HEAD observation of absence, not on a DELETE response alone.
export async function removeVerifiedGalleryObjects(storage,paths){
  if(storage?.provider!=='r2'||!Array.isArray(paths)||paths.length===0||new Set(paths).size!==paths.length)
    fail('INVALID_OBJECT_REF','Invalid gallery cleanup allocation.');
  const refs=paths.map(key=>objectRef({category:'gallery',key}));
  for(const ref of refs){
    try{await storage.remove(ref);}catch(error){if(error?.code!=='OBJECT_NOT_FOUND')throw error;}
    let absent=false;
    try{await storage.head(ref);}catch(error){if(error?.code==='OBJECT_NOT_FOUND')absent=true;else throw error;}
    if(!absent)fail('STORAGE_DELETE_UNVERIFIED','Storage object removal could not be verified.');
  }
}
export async function deleteR2GalleryMedia({query,storage,userId,galleryId,mediaId}){
  const call=async action=>{
    const result=await query('select subscriptions.gallery_delete_runtime($1::uuid,$2::uuid,$3::uuid,$4::text) as deletion',[userId,galleryId,mediaId,action]);
    const row=result?.rows?.[0]?.deletion;
    if(row?.media_id!==mediaId||typeof row.completed!=='boolean'||!Array.isArray(row.paths))
      fail('MEDIA_DELETE_INCOMPLETE','Invalid deletion state.');
    return row;
  };
  const pending=await call('begin');
  if(!pending.completed){
    await removeVerifiedGalleryObjects(storage,pending.paths);
    if(!(await call('complete')).completed)fail('MEDIA_DELETE_INCOMPLETE','Deletion could not be committed.');
  }
  return {deleted:true,media_id:mediaId};
}
export async function recoverR2GalleryReservation({query,storage,reservationId,apply=false,drained=false,kind='reservation'}){
  if(!['reservation','preview'].includes(kind))fail('INVALID_RECOVERY_ACTION','Invalid recovery type.');
  const statement=kind==='preview'?'select subscriptions.gallery_preview_recovery_runtime($1::uuid,$2::text) as recovery':'select subscriptions.gallery_recovery_runtime($1::uuid,$2::text) as recovery';
  const terminal=kind==='preview'?['committed','cancelled']:['completed','cancelled'];
  const call=async action=>{
    const result=await query(statement,[reservationId,action]);
    const row=result?.rows?.[0]?.recovery;
    if(!row||!Array.isArray(row.paths)||typeof row.eligible!=='boolean')
      fail('RESERVATION_RECOVERY_REQUIRED','Invalid recovery state.');
    return row;
  };
  const inspected=await call('inspect');
  if(!apply||terminal.includes(inspected.state))return inspected;
  if(!drained||!inspected.eligible)fail('RESERVATION_CLEANUP_UNVERIFIED','Stop and drain all writers before reconciliation.');
  const pending=await call('begin');
  if(terminal.includes(pending.state))return pending;
  await removeVerifiedGalleryObjects(storage,pending.paths);
  const completed=await call('complete');
  if(!terminal.includes(completed.state))fail('RESERVATION_RECOVERY_REQUIRED','Recovery remains incomplete.');
  return completed;
}
