import { Router } from 'express';
import {beginR2PhotoUpload,finalizeR2PhotoUpload,cancelR2PhotoUpload,beginR2VideoUpload,finalizeR2VideoUpload,cancelR2VideoUpload} from '../controllers/galleryR2UploadController.js';
import { requireAuth } from '../middleware/authMiddleware.js';
import { listGalleries,galleryOptions,getGallery,postGallery,patchGallery,postMedia,deleteMedia,deleteGallery } from '../controllers/photographerGalleriesController.js';
import { generateMediaPreview } from '../controllers/photographerMediaPreviewController.js';
import { previewRegenerationCheck, regenerateMediaPreview } from '../controllers/photographerPreviewRegenerationController.js';

// Router for photographer galleries-related routes
const router=Router();

// Apply authentication middleware to all photographer galleries routes
router.use(requireAuth);
router.get('/',listGalleries);
router.get('/options',galleryOptions);
router.get('/:id',getGallery);
router.post('/',postGallery);
router.patch('/:id',patchGallery);
router.post('/:id/media',postMedia);
router.post('/:id/r2-uploads',beginR2PhotoUpload);
router.post('/:id/r2-uploads/:reservationId/finalize',finalizeR2PhotoUpload);
router.post('/:id/r2-uploads/:reservationId/cancel',cancelR2PhotoUpload);
router.post('/:id/r2-video-uploads',beginR2VideoUpload);
router.post('/:id/r2-video-uploads/:reservationId/finalize',finalizeR2VideoUpload);
router.post('/:id/r2-video-uploads/:reservationId/cancel',cancelR2VideoUpload);
router.post('/:id/media/:mediaId/preview',generateMediaPreview);
router.get('/:id/media/:mediaId/preview/regeneration-check',previewRegenerationCheck);
router.post('/:id/media/:mediaId/preview/regenerate',regenerateMediaPreview);
router.delete('/:id/media/:mediaId',deleteMedia);
router.delete('/:id',deleteGallery);
export default router;
