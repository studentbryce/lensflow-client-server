import {createUserSupabaseClient} from '../config/supabaseUser.js';
import {resolvePhotographer} from '../services/photographerBookingFormService.js';
import {isUuid} from '../services/mediaPreviewPaths.js';
import {queryGalleryRuntime,r2GalleryUploadsEnabled} from '../config/galleryRuntimeDb.js';
import {createGalleryRuntimeRepository} from '../storage/galleryRuntimeRepository.js';
import {createUploadReservationService} from '../storage/uploadReservationService.js';
import {finalizeGalleryPhoto,prepareGalleryPhoto} from '../storage/galleryPhotoUploadService.js';
import {openR2Storage} from '../storage/r2Storage.js';
import {fail} from '../storage/storageContract.js';

const errors={
  GALLERY_NOT_FOUND:[404,'Gallery not available.'],RESERVATION_NOT_FOUND:[404,'Upload reservation not available.'],
  INVALID_UPLOAD_RESERVATION:[400,'Invalid photo upload request.'],INVALID_FILE:[400,'Invalid photo name.'],
  PHOTO_REQUIRED:[415,'The R2 photo workflow accepts JPEG, PNG or WebP only.'],
  SUBSCRIPTION_QUOTA_EXCEEDED:[409,'Not enough storage for this photo and its temporary copies.'],
  STORAGE_INVENTORY_UNVERIFIED:[409,'Storage migration has not been activated for this photographer.'],
  RESERVATION_OPERATION_CONFLICT:[409,'This operation has already been used.'],
  RESERVATION_NOT_FINALIZABLE:[409,'This upload cannot be finalized. It may need reconciliation.'],
  RESERVATION_NOT_CANCELLABLE:[409,'This upload cannot be cancelled.'],
  RESERVATION_EXPIRED:[409,'The upload signing window expired.'],
  OBJECT_NOT_FOUND:[409,'The staged photo has not arrived.'],
  UPLOAD_METADATA_MISMATCH:[409,'The staged photo differs from the reservation.'],
  UPLOAD_CONTENT_INVALID:[415,'The uploaded photo could not be validated.'],
  INVALID_PREVIEW_SIZE:[409,'The protected preview exceeds the processing allowance.'],
  INVALID_STORAGE_CONFIG:[503,'Gallery storage is not configured.']
};
function validate(body,allowed){
  if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!allowed.includes(k)))
    fail('INVALID_UPLOAD_RESERVATION','Invalid upload request.');
}
function handler(action){return async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!r2GalleryUploadsEnabled())return res.status(503).json({success:false,error:{code:'R2_UPLOADS_DISABLED',message:'R2 gallery uploads are not enabled.'}});
  let storage;
  try{
    const galleryId=req.params.id;
    if(!isUuid(galleryId))fail('INVALID_UPLOAD_RESERVATION','Invalid gallery.');
    if(action!=='begin'&&!isUuid(req.params.reservationId))fail('INVALID_UPLOAD_RESERVATION','Invalid reservation.');
    validate(req.body,action==='begin'?['operationKey','size','type']:action==='finalize'?['fileName']:[]);
    const db=createUserSupabaseClient(req.accessToken);
    const p=await resolvePhotographer(db,req.user.id);
    const photographerId=p.photographer_id;
    const authorizeGallery=async({photographerId:pid,galleryId:gid})=>{
      if(pid!==photographerId||gid!==galleryId)return false;
      const {data,error}=await db.from('galleries').select('gallery_id').eq('gallery_id',gid).eq('photographer_id',pid).maybeSingle();
      return !error&&!!data;
    };
    if(!await authorizeGallery({photographerId,galleryId}))fail('GALLERY_NOT_FOUND','Gallery not available.');
    const repository=createGalleryRuntimeRepository({query:queryGalleryRuntime,userId:req.user.id,galleryId,photographerId});
    storage=await openR2Storage();
    const service=createUploadReservationService({repository,storage,authorizeGallery,verifyContent:async({storage,ref,etag,size,type})=>{
      await prepareGalleryPhoto(storage,ref,{etag,size,contentType:type},p.business_name);return true;
    }});
    let data;
    if(action==='begin'){
      if(!['image/jpeg','image/png','image/webp'].includes(req.body.type))fail('PHOTO_REQUIRED','Photo required.');
      data=await service.begin({photographerId,galleryId,operationKey:req.body.operationKey,size:req.body.size,type:req.body.type});
    }else if(action==='finalize'){
      data=await finalizeGalleryPhoto({repository,storage,authorizeGallery,photographerId,galleryId,reservationId:req.params.reservationId,fileName:req.body.fileName,businessName:p.business_name});
    }else data=await service.cancel({photographerId,galleryId,reservationId:req.params.reservationId});
    return res.status(200).json({success:true,data});
  }catch(error){
    const code=Object.hasOwn(errors,error?.code)?error.code:Object.hasOwn(errors,error?.message)?error.message:null;
    const [status,message]=code?errors[code]:[error?.status===403?403:502,'Gallery upload could not be completed.'];
    return res.status(status).json({success:false,error:{code:code??'R2_UPLOAD_FAILED',message}});
  }finally{storage?.close();}
};}
export const beginR2PhotoUpload=handler('begin');
export const finalizeR2PhotoUpload=handler('finalize');
export const cancelR2PhotoUpload=handler('cancel');
