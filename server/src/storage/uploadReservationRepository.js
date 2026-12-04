// Parameterized internal SQL adapter. query must be supplied by a narrowly
// authorized trusted backend transport, not the session-bound browser RPC client.
// V2.3.5 deliberately grants no database role access; provision the transport
// and least-privilege privileges during V2.3.6, before enabling routes.
import {fail} from './storageContract.js';

export function createUploadReservationRepository(query){
  if(typeof query!=='function')fail('INVALID_STORAGE_CONFIG','Trusted reservation transport required.');
  async function one(sql,values){
    const result=await query(sql,values);
    if(result?.rows?.length!==1)fail('RESERVATION_NOT_FOUND','Upload reservation not available.');
    return result.rows[0];
  }
  return Object.freeze({
    reserve:({photographerId,galleryId,operationKey,size,type})=>one(
      'select * from subscriptions.reserve_gallery_upload($1::uuid,$2::uuid,$3::uuid,$4::bigint,$5::text)',
      [photographerId,galleryId,operationKey,size,type]),
    get:({photographerId,reservationId})=>one(
      'select * from subscriptions.upload_reservations where photographer_id=$1::uuid and reservation_id=$2::uuid',
      [photographerId,reservationId]),
    claim:({photographerId,reservationId})=>one(
      'select * from subscriptions.claim_gallery_upload($1::uuid,$2::uuid)',[photographerId,reservationId]),
    commit:({photographerId,reservationId,size,type,etag})=>one(
      'select * from subscriptions.commit_gallery_upload($1::uuid,$2::uuid,$3::bigint,$4::text,$5::text)',
      [photographerId,reservationId,size,type,etag]),
    claimPhoto:({photographerId,reservationId,previewBytes})=>one(
      'select * from subscriptions.claim_gallery_photo($1::uuid,$2::uuid,$3::bigint)',[photographerId,reservationId,previewBytes]),
    commitPhoto:({photographerId,reservationId,fileName,size,type,etag,previewBytes,previewEtag})=>one(
      'select * from subscriptions.commit_gallery_photo($1::uuid,$2::uuid,$3::text,$4::bigint,$5::text,$6::text,$7::bigint,$8::text)',
      [photographerId,reservationId,fileName,size,type,etag,previewBytes,previewEtag]),
    cancel:({photographerId,reservationId})=>one(
      'select * from subscriptions.cancel_gallery_upload($1::uuid,$2::uuid)',[photographerId,reservationId])
  });
}
