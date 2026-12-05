import {createUserSupabaseClient} from '../config/supabaseUser.js';
import {resolvePhotographer} from '../services/photographerBookingFormService.js';
import {isUuid} from '../services/mediaPreviewPaths.js';
import {queryGalleryRuntime,r2GalleryUploadsEnabled,r2GalleryPilotEnabled,galleryUploadMode} from '../config/galleryRuntimeDb.js';
import {createGalleryRuntimeRepository} from '../storage/galleryRuntimeRepository.js';
import {createUploadReservationService} from '../storage/uploadReservationService.js';
import {finalizeGalleryPhoto,prepareGalleryPhoto} from '../storage/galleryPhotoUploadService.js';
import {verifyGalleryVideo,r2GalleryVideosEnabled} from '../storage/galleryVideoValidation.js';
import {openR2Storage} from '../storage/r2Storage.js';
import {fail} from '../storage/storageContract.js';

const errors={
  GALLERY_PILOT_SCOPE_DENIED:[403,'This gallery is not included in the photo pilot.'],
  GALLERY_NOT_FOUND:[404,'Gallery not available.'],RESERVATION_NOT_FOUND:[404,'Upload reservation not available.'],
  INVALID_UPLOAD_RESERVATION:[400,'Invalid photo upload request.'],INVALID_FILE:[400,'Invalid photo name.'],
  PHOTO_REQUIRED:[415,'The R2 photo workflow accepts JPEG, PNG or WebP only.'],
  VIDEO_REQUIRED:[415,'The video workflow accepts MP4, MOV or WebM only.'],
  VIDEO_VALIDATION_UNAVAILABLE:[503,'Video validation is not available.'],
  VIDEO_VALIDATION_BUSY:[409,'Another video is being validated. Retry shortly.'],
  SUBSCRIPTION_FEATURE_UNAVAILABLE:[403,'Your subscription does not include video galleries.'],
  SUBSCRIPTION_QUOTA_EXCEEDED:[409,'Not enough available storage for this upload.'],
   STORAGE_PHYSICAL_CAPACITY_EXCEEDED:[409,'Upload processing is temporarily at capacity. Retry after storage cleanup.'],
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
function handler(action,kind='photo'){return async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!r2GalleryUploadsEnabled()&&!r2GalleryPilotEnabled())return res.status(503).json({success:false,error:{code:'R2_UPLOADS_DISABLED',message:'R2 gallery uploads are not enabled.'}});
  if(kind==='video'&&(!r2GalleryUploadsEnabled()||!r2GalleryVideosEnabled()))return res.status(503).json({success:false,error:{code:'VIDEO_VALIDATION_UNAVAILABLE',message:'R2 video uploads are not enabled.'}});
  let storage;
  try{
    const galleryId=req.params.id;
    if(!isUuid(galleryId))fail('INVALID_UPLOAD_RESERVATION','Invalid gallery.');
    if(action!=='begin'&&!isUuid(req.params.reservationId))fail('INVALID_UPLOAD_RESERVATION','Invalid reservation.');
    validate(req.body,action==='begin'?['operationKey','size','type']:action==='finalize'?['fileName']:[]);
    if(action==='finalize'&&(typeof req.body.fileName!=='string'||!req.body.fileName.trim()||req.body.fileName.length>255||[...req.body.fileName].some(c=>c.charCodeAt(0)<32||c.charCodeAt(0)===127)))fail('INVALID_FILE','Invalid media name.');
    const db=createUserSupabaseClient(req.accessToken);
    const p=await resolvePhotographer(db,req.user.id);
    const photographerId=p.photographer_id;
    const mode=await galleryUploadMode({userId:req.user.id,galleryId});
    if(!['pilot','full'].includes(mode.mode)||kind==='video'&&mode.mode!=='full')fail('GALLERY_PILOT_SCOPE_DENIED','Gallery upload not enabled.');
    const authorizeGallery=async({photographerId:pid,galleryId:gid})=>{
      if(pid!==photographerId||gid!==galleryId)return false;
      const {data,error}=await db.from('galleries').select('gallery_id').eq('gallery_id',gid).eq('photographer_id',pid).maybeSingle();
      return !error&&!!data;
    };
    if(!await authorizeGallery({photographerId,galleryId}))fail('GALLERY_NOT_FOUND','Gallery not available.');
    const repository=createGalleryRuntimeRepository({query:queryGalleryRuntime,userId:req.user.id,galleryId,photographerId,kind,fileName:req.body.fileName?.trim?.()});
    storage=await openR2Storage();
    const service=createUploadReservationService({repository,storage,authorizeGallery,verifyContent:async({storage,ref,etag,size,type})=>{
      if(kind==='video')return verifyGalleryVideo({storage,ref,etag,size,type});
      await prepareGalleryPhoto(storage,ref,{etag,size,contentType:type},p.business_name);return true;
    }});
    let data;
    if(action==='begin'){
      if(kind==='photo'&&!['image/jpeg','image/png','image/webp'].includes(req.body.type))fail('PHOTO_REQUIRED','Photo required.');
      if(kind==='video'&&!['video/mp4','video/quicktime','video/webm'].includes(req.body.type))fail('VIDEO_REQUIRED','Video required.');
      data=await service.begin({photographerId,galleryId,operationKey:req.body.operationKey,size:req.body.size,type:req.body.type});
    }else if(action==='finalize'){
      data=kind==='video'?await service.finalize({photographerId,galleryId,reservationId:req.params.reservationId}):await finalizeGalleryPhoto({repository,storage,authorizeGallery,photographerId,galleryId,reservationId:req.params.reservationId,fileName:req.body.fileName,businessName:p.business_name});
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

export const beginR2VideoUpload=handler('begin','video');
export const finalizeR2VideoUpload=handler('finalize','video');
export const cancelR2VideoUpload=handler('cancel','video');
