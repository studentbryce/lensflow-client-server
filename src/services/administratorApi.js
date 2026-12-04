import { apiFetch } from './apiClient';
const root='/api/admin';
async function request(path,token,options={}) {
  if(!token)throw new Error('Administrator session required.');
  const result=await apiFetch(root+path,{...options,accessToken:token});
  if(result?.success!==true)throw new Error('Administrator request failed.');
  return result.data;
}
export const adminIdentity=(token,signal)=>request('/me',token,{signal});
export const adminPlans=(token,signal)=>request('/plans',token,{signal});
export const adminList=(kind,token,offset=0,signal)=>request('/'+kind+'?limit=50&offset='+offset,token,{signal});
export const adminUsage=(id,token,signal)=>request('/photographers/'+encodeURIComponent(id)+'/usage',token,{signal});
export const adminMutation=(path,token,body,method='POST')=>request(path,token,{method,body:JSON.stringify(body)});
