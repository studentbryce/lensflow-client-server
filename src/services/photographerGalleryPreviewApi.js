import { apiFetch } from './apiClient';

/** Authenticated Express call; does not upload image bytes through Express. */
export async function apiGeneratePhotographerGalleryImagePreview(galleryId, mediaId) {
  const response = await apiFetch(
    `/api/photographer/galleries/${encodeURIComponent(galleryId)}/media/${encodeURIComponent(mediaId)}/preview`,
    { method: 'POST' }
  );
  return response.data;
}

// Existing previews are explicitly regenerated via the authenticated API.
export async function apiCheckPhotographerPreviewRegeneration(galleryId,mediaId){
  const response=await apiFetch(`/api/photographer/galleries/${encodeURIComponent(galleryId)}/media/${encodeURIComponent(mediaId)}/preview/regeneration-check`);
  return response.data;
}
export async function apiRegeneratePhotographerPreview(galleryId,mediaId){
  const response=await apiFetch(`/api/photographer/galleries/${encodeURIComponent(galleryId)}/media/${encodeURIComponent(mediaId)}/preview/regenerate`,{
    method:'POST',body:JSON.stringify({confirm:'REGENERATE_PREVIEW'})
  });
  return response.data;
}
