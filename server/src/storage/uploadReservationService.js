import {byteCount,contentType,objectRef,fail} from './storageContract.js';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function uuid(value){
  if(typeof value!=='string'||!UUID.test(value))fail('INVALID_UPLOAD_RESERVATION','Invalid upload identity.');
  return value;
}
function matches(row,photographerId,galleryId){
  if(!row||row.photographer_id!==photographerId||row.gallery_id!==galleryId)
    fail('RESERVATION_NOT_FOUND','Upload reservation not available.');
  return row;
}
function verifiedMetadata(info,row){
  const size=Number(row.byte_size);
  if(!info||info.size!==size||info.contentType!==row.content_type||typeof info.etag!=='string'||!info.etag)
    fail('UPLOAD_METADATA_MISMATCH','Stored object does not match the reservation.');
  return info;
}
function output(row){
  return {reservationId:row.reservation_id,state:row.state,objectId:row.finalized_object_id??null,...(row.media_id?{mediaId:row.media_id}:{})};
}
// Internal service only. The caller must derive photographerId from an
// authenticated session; authorizeGallery must independently verify access.
// verifyContent is mandatory and must inspect the exact ETag-bound object,
// not simply return true from a browser-reported MIME type.
export function createUploadReservationService({repository,storage,authorizeGallery,verifyContent,now=Date.now}){
  if(!repository||storage?.provider!=='r2'||typeof authorizeGallery!=='function'||typeof verifyContent!=='function')
    fail('INVALID_STORAGE_CONFIG','Trusted upload dependencies required.');
  async function authorized(photographerId,galleryId){
    uuid(photographerId);uuid(galleryId);
    if(await authorizeGallery({photographerId,galleryId})!==true)
      fail('GALLERY_NOT_FOUND','Gallery not available.');
  }
  async function lookup(photographerId,galleryId,reservationId){
    await authorized(photographerId,galleryId);uuid(reservationId);
    const row=matches(await repository.get({photographerId,reservationId}),photographerId,galleryId);
    if(row.reservation_id!==reservationId)fail('RESERVATION_NOT_FOUND','Upload reservation not available.');
    return row;
  }
  return Object.freeze({
    async begin({photographerId,galleryId,operationKey,size,type}){
      await authorized(photographerId,galleryId);uuid(operationKey);
      byteCount(size);contentType(type);
      if(!['image/jpeg','image/png','image/webp','video/mp4','video/quicktime','video/webm'].includes(type)||
        size>(type.startsWith('image/')?26214400:262144000))
        fail('INVALID_UPLOAD_RESERVATION','Unsupported gallery media or size.');
      const row=matches(await repository.reserve({photographerId,galleryId,operationKey,size,type}),photographerId,galleryId);
      if(row.operation_key!==operationKey||Number(row.byte_size)!==size||row.content_type!==type)
        fail('RESERVATION_OPERATION_CONFLICT','Upload reservation does not match request.');
      if(row.state!=='reserved')return output(row);
      // Fixed database signing deadline: retries cannot extend it. Leave
      // margin for clock skew; do not sign if deadline has already passed.
      const remaining=Math.floor((Date.parse(row.sign_until)-now())/1000)-5;
      if(!Number.isSafeInteger(remaining)||remaining<1)
        fail('RESERVATION_EXPIRED','Upload signing window expired.');
      const upload=await storage.signUpload(objectRef({category:'staging',key:row.staging_key}),{size,type,expiresIn:Math.min(120,remaining)});
      return {...output(row),upload};
    },
    async finalize({photographerId,galleryId,reservationId}){
      const args={photographerId,reservationId};
      const row=await lookup(photographerId,galleryId,reservationId);
      if(['committed_cleanup','completed'].includes(row.state))return output(row);
      if(row.state!=='reserved')fail('RESERVATION_NOT_FINALIZABLE','Upload requires reconciliation or cannot be finalized.');
      const stage=objectRef({category:'staging',key:row.staging_key});
      const target=objectRef({category:'gallery',key:row.final_key});
      // Missing uploads or failed content verification do not acquire a
      // finalization claim. Validate against provider metadata and exact ETag.
      const info=verifiedMetadata(await storage.head(stage),row);
      if(await verifyContent({storage,ref:stage,etag:info.etag,size:info.size,type:info.contentType})!==true)
        fail('UPLOAD_CONTENT_INVALID','Uploaded content could not be verified.');
      const claimed=matches(await repository.claim(args),photographerId,galleryId);
      if(claimed.state!=='finalizing'||claimed.reservation_id!==reservationId||
        claimed.staging_key!==row.staging_key||claimed.final_key!==row.final_key||
        Number(claimed.byte_size)!==info.size||claimed.content_type!==info.contentType)
        fail('RESERVATION_NOT_FINALIZABLE','Finalization claim mismatch.');
      // No generic retry or cancellation after the claim: if an operation
      // fails, preserve both byte liabilities for trusted recovery.
      const copied=verifiedMetadata(await storage.copy(stage,target,{sourceEtag:info.etag}),claimed);
      const committed=matches(await repository.commit({...args,size:copied.size,type:copied.contentType,etag:copied.etag}),photographerId,galleryId);
      if(committed.reservation_id!==reservationId||!['committed_cleanup','completed'].includes(committed.state)||!committed.finalized_object_id)
        fail('RESERVATION_NOT_FINALIZABLE','Finalization result mismatch.');
      return output(committed);
    },
    async cancel({photographerId,galleryId,reservationId}){
      await lookup(photographerId,galleryId,reservationId);
      const row=matches(await repository.cancel({photographerId,reservationId}),photographerId,galleryId);
      return output(row);
    }
  });
}
