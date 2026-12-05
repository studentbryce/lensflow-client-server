import { apiFetch } from './apiClient';
const base='/api/photographer/website';
export const apiGetPhotographerWebsite=()=>apiFetch(base).then(r=>r.data);
export const apiSavePhotographerWebsite=data=>apiFetch(base,{method:'PUT',body:JSON.stringify(data)}).then(r=>r.data);
export const apiListPhotographerPortfolio=()=>apiFetch(`${base}/portfolio`).then(r=>r.data);
export const apiGetPortfolioOptions=()=>apiFetch(`${base}/portfolio/options`).then(r=>r.data);
export const apiCreatePortfolioItem=data=>apiFetch(`${base}/portfolio`,{method:'POST',body:JSON.stringify(data)}).then(r=>r.data);
export const apiUpdatePortfolioItem=(id,data)=>apiFetch(`${base}/portfolio/${encodeURIComponent(id)}`,{method:'PATCH',body:JSON.stringify(data)}).then(r=>r.data);
export const apiDeletePortfolioItem=id=>apiFetch(`${base}/portfolio/${encodeURIComponent(id)}`,{method:'DELETE'}).then(r=>r.data);
export const apiReorderPortfolio=ids=>apiFetch(`${base}/portfolio/order`,{method:'PUT',body:JSON.stringify({ids})}).then(r=>r.data);

export async function apiUploadWebsiteR2Image(slot,file,operationKey){
  const path=base+'/r2-uploads';
  const reservation=(await apiFetch(path,{method:'POST',body:JSON.stringify({slot,operationKey,size:file.size,type:file.type})})).data;
  if(reservation.state==='reserved'){
    if(reservation.upload?.method!=='PUT')throw new Error('Image upload reservation unavailable.');
    const response=await fetch(reservation.upload.url,{method:'PUT',headers:reservation.upload.headers,body:file,credentials:'omit',referrerPolicy:'no-referrer',redirect:'error'});
    if(!response.ok)throw new Error('Image upload could not be completed. Retry with the same file.');
  }else if(!['cleanup','completed'].includes(reservation.state))throw new Error('Image upload requires reconciliation.');
  return (await apiFetch(path+'/'+encodeURIComponent(reservation.uploadId)+'/finalize',{method:'POST',body:'{}'})).data;
}

export const apiImportPortfolioDraft=body=>apiFetch(base+'/portfolio/import-draft',{method:'POST',body:JSON.stringify(body)}).then(r=>r.data);

export const apiGetBusinessBranding=()=>apiFetch(base+'/branding').then(r=>r.data);
export const apiSaveBusinessBranding=body=>apiFetch(base+'/branding',{method:'PUT',body:JSON.stringify(body)}).then(r=>r.data);
