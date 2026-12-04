import {fail} from './storageContract.js';
// Fixed SQL statement, fixed verified user and gallery context. No arbitrary
// SQL text or tenant identity from a browser request.
export function createGalleryRuntimeRepository({query,userId,galleryId,photographerId}){
  async function call(action,args){
    if(args.photographerId!==photographerId)fail('GALLERY_NOT_FOUND','Gallery not available.');
    const result=await query('select subscriptions.gallery_photo_runtime($1::uuid,$2::uuid,$3::text,$4::jsonb) as reservation',
      [userId,galleryId,action,JSON.stringify(args)]);
    const row=result?.rows?.[0]?.reservation;
    if(!row||row.photographer_id!==photographerId||row.gallery_id!==galleryId)fail('RESERVATION_NOT_FOUND','Upload reservation not available.');
    return row;
  }
  return Object.freeze({
    reserve:args=>call('reserve',args),get:args=>call('get',args),
    claimPhoto:args=>call('claim',args),commitPhoto:args=>call('commit',args),
    cancel:args=>call('cancel',args)
  });
}
