import {useEffect,useRef,useState} from 'react';
import {apiGetBusinessBranding,apiSaveBusinessBranding,apiUploadWebsiteR2Image} from '../../services/photographerWebsiteApi';

function BrandingImage({slot,label,attachment,onSaved,disabled}){
 const [file,setFile]=useState(null);
 const [approve,setApprove]=useState(Boolean(attachment?.approved));
 const [preview,setPreview]=useState('');
 const [saving,setSaving]=useState(false);
 const [message,setMessage]=useState('');
 const [error,setError]=useState('');
 const operation=useRef(null);
 const lock=useRef(false);
 const objectUrl=useRef(null);
 useEffect(()=>()=>{if(objectUrl.current)URL.revokeObjectURL(objectUrl.current);},[]);
 function choose(event){
  const chosen=event.target.files?.[0];event.target.value='';
  if(!chosen||lock.current)return;
  if(!['image/jpeg','image/png','image/webp'].includes(chosen.type)||chosen.size<1||chosen.size>25*1048576){setError('Choose a JPEG, PNG or WebP image up to 25 MiB.');return;}
  if(objectUrl.current)URL.revokeObjectURL(objectUrl.current);
  objectUrl.current=URL.createObjectURL(chosen);
  setPreview(objectUrl.current);setFile(chosen);
  operation.current={operationKey:crypto.randomUUID()};
  setError('');setMessage('');
 }
 async function save(remove=false){
  if(disabled||lock.current)return;
  if(remove&&!window.confirm('Remove this branding image? Stored versions remain accounted for until reconciliation.'))return;
  if(!remove&&approve&&!window.confirm('Approve this branding image for publication when your website is visible?'))return;
  lock.current=true;setSaving(true);setError('');setMessage('');
  try{
   let assetId=remove?null:attachment?.assetId;
   if(file&&!remove){
    const op=operation.current;
    if(!op.assetId)op.assetId=(await apiUploadWebsiteR2Image(slot,file,op.operationKey)).assetId;
    assetId=op.assetId;
   }
   if(!remove&&!assetId)throw new Error('Choose an image first.');
   const result=await apiSaveBusinessBranding({slot,assetId,confirm:!remove&&approve});
   onSaved(result.attachments);
   if(objectUrl.current){URL.revokeObjectURL(objectUrl.current);objectUrl.current=null;}
   operation.current=null;setFile(null);setPreview('');
   if(remove)setApprove(false);
   setMessage(result.publicationPending?'Image saved; publication needs reconciliation.':'Branding image saved.');
  }catch(err){setError(err?.message||'Unable to save branding image.');}
  finally{lock.current=false;setSaving(false);}
 }
 return <div className="settings-field settings-field--full">
  <label htmlFor={'business-brand-'+slot}>{label}</label>
  {(preview||attachment?.previewUrl)&&<img src={preview||attachment.previewUrl} alt={label+' preview'} referrerPolicy="no-referrer" style={{maxWidth:240,maxHeight:160,objectFit:'contain',alignSelf:'flex-start'}}/>}
  <input id={'business-brand-'+slot} type="file" accept="image/jpeg,image/png,image/webp" disabled={saving||disabled} onChange={choose}/>
  <small>JPEG, PNG or WebP, up to 25 MiB. Private draft, maximum 1,024 px.</small>
  <label><input type="checkbox" checked={approve} disabled={saving||disabled} onChange={e=>setApprove(e.target.checked)}/> Approve for the published website</label>
  <div className="settings-form-actions">
   <button type="button" className="settings-primary-button" disabled={saving||disabled||(!file&&!attachment)} onClick={()=>save(false)}>{saving?'Saving…':'Save '+label.toLowerCase()}</button>
   <button type="button" className="settings-primary-button" disabled={saving||disabled||!attachment} onClick={()=>save(true)}>Remove</button>
  </div>
  {attachment?.publicationPending&&<p role="status">Approved image awaiting publication or reconciliation.</p>}
  {message&&<p role="status">{message}</p>}{error&&<p role="alert">{error}</p>}
 </div>;
}
export default function BusinessBranding(){
 const [data,setData]=useState(null);
 const [error,setError]=useState('');
 useEffect(()=>{
  let active=true;
  apiGetBusinessBranding().then(value=>{if(active)setData(value);}).catch(()=>{if(active)setError('Unable to load business branding.');});
  return()=>{active=false;};
 },[]);
 if(error)return <p role="alert">{error}</p>;
 if(!data||data.mode==='legacy')return null;
 if(data.mode==='paused')return <p role="status">Business image changes are paused until storage migration is approved.</p>;
 return <section className="settings-form">
  <h3>Business branding</h3>
  <p>Save your logo and business profile photograph independently. Public R2 website delivery is not enabled yet. Reload to renew saved previews.</p>
  <div className="settings-form-grid">
   {['logo','profile'].map(slot=><BrandingImage key={slot} slot={slot} label={slot==='logo'?'Business logo':'Business profile image'} attachment={data.attachments?.find(a=>a.slot===slot)} onSaved={attachments=>setData(current=>({...current,attachments:[...(current.attachments??[]).filter(a=>a.slot!==slot),...(attachments??[]).filter(a=>a.slot===slot)]}))} disabled={false}/>)}
  </div>
 </section>;
}
