import { apiFetch } from './apiClient';
const base='/api/photographer/galleries';
export const apiListPhotographerGalleries=()=>apiFetch(base).then(r=>r.data);
export const apiGetPhotographerGalleryOptions=()=>apiFetch(`${base}/options`).then(r=>r.data);
export const apiGetPhotographerGallery=id=>apiFetch(`${base}/${encodeURIComponent(id)}`).then(r=>r.data);
export const apiCreatePhotographerGallery=values=>apiFetch(base,{method:'POST',body:JSON.stringify(values)}).then(r=>r.data);
export const apiUpdatePhotographerGallery=(id,values)=>apiFetch(`${base}/${encodeURIComponent(id)}`,{method:'PATCH',body:JSON.stringify(values)}).then(r=>r.data);
export const apiCreatePhotographerGalleryMedia=(id,values)=>apiFetch(`${base}/${encodeURIComponent(id)}/media`,{method:'POST',body:JSON.stringify(values)}).then(r=>r.data);
export const apiDeletePhotographerGalleryMedia=(id,mediaId)=>apiFetch(`${base}/${encodeURIComponent(id)}/media/${encodeURIComponent(mediaId)}`,{method:'DELETE'}).then(r=>r.data);
export const apiDeletePhotographerGallery=id=>apiFetch(`${base}/${encodeURIComponent(id)}`,{method:'DELETE'}).then(r=>r.data);

export async function apiUploadR2GalleryPhoto(id,file){
  const endpoint=file.type.startsWith('video/')?'r2-video-uploads':'r2-uploads';
  const path=`${base}/${encodeURIComponent(id)}/${endpoint}`;
  const operationKey=crypto.randomUUID();
  const reservation=(await apiFetch(path,{method:'POST',body:JSON.stringify({operationKey,size:file.size,type:file.type})})).data;
  const reservationPath=`${path}/${encodeURIComponent(reservation.reservationId)}`;
  if(!reservation.upload||reservation.upload.method!=='PUT')throw new Error('Media reservation is unavailable.');
  try{
    const response=await fetch(reservation.upload.url,{method:'PUT',headers:reservation.upload.headers,body:file,credentials:'omit',referrerPolicy:'no-referrer',redirect:'error'});
    if(!response.ok)throw new Error('Cloudflare could not accept the media upload.');
  }catch{
    // Do not expose the signed URL or release capacity here. The cancellation
    // request preserves staging liability until trusted cleanup.
    try{await apiFetch(reservationPath+'/cancel',{method:'POST',body:'{}'});}catch{/* recovery retains allocation */}
    throw new Error('Media upload failed. Please try again after storage reconciliation.');
  }
  // Do not cancel on an ambiguous finalization response; the commit may have succeeded.
  return (await apiFetch(reservationPath+'/finalize',{method:'POST',body:JSON.stringify({fileName:file.name})})).data;
}
