import {useConfirmAction} from '../../context/confirmationStore';
import {BiImageAdd,BiTrash,BiSave,BiCheckCircle} from 'react-icons/bi';
import './BusinessBranding.css';
import {useEffect,useRef,useState} from 'react';
import {apiGetBusinessBranding,apiSaveBusinessBranding,apiUploadWebsiteR2Image} from '../../services/photographerWebsiteApi';

function BrandingImage({slot,label,attachment,onSaved,disabled}){
 const confirmAction=useConfirmAction();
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
  if(remove&&!(await confirmAction('Remove this branding image from your business profile and published website? Stored versions remain accounted for until reconciliation.',{title:'Remove '+label.toLowerCase(),confirmLabel:'Remove image',variant:'danger'})))return;
  if(!remove&&approve&&!(await confirmAction('Approve this branding image for publication when your website is visible?',{title:'Approve '+label.toLowerCase(),confirmLabel:'Approve and save'})))return;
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
 const image=preview||attachment?.previewUrl;
 return <article className="business-branding-card">
  <div className="business-branding-card-heading">
   <div>
    <h4>{label}</h4>
    <p>{slot==='logo'?'Display your brand in the website header.':'Introduce yourself on your photography website.'}</p>
   </div>
   <span className="settings-status-pill">{file?'Unsaved':attachment?.approved?'Approved':attachment?'Private draft':'No image'}</span>
  </div>
  <div className="business-branding-body">
   <div className={'business-branding-preview business-branding-preview--'+slot}>
    {image?<img src={image} alt={label+' preview'} referrerPolicy="no-referrer"/>:<BiImageAdd aria-hidden="true"/>}
   </div>
   <div className="business-branding-upload">
    <label htmlFor={'business-brand-'+slot} className="business-branding-file-label">Image file</label>
    <input id={'business-brand-'+slot} type="file" accept="image/jpeg,image/png,image/webp" disabled={saving||disabled} onChange={choose}/>
    <small className="settings-field-help">JPEG, PNG or WebP · up to 25 MiB · maximum 1,024 px.</small>
    <label className="business-branding-approval">
     <input type="checkbox" checked={approve} disabled={saving||disabled} onChange={e=>setApprove(e.target.checked)}/>
     <span>Approve for the published website</span>
    </label>
   </div>
  </div>
  {attachment?.publicationPending&&<p className="business-branding-note" role="status">Approved image awaiting website publication or reconciliation.</p>}
  {message&&<div className="settings-status settings-status--success" role="status"><BiCheckCircle aria-hidden="true"/>{message}</div>}
  {error&&<div className="settings-status settings-status--error" role="alert">{error}</div>}
  <div className="business-branding-actions">
   <button type="button" className="settings-secondary-button business-branding-remove" disabled={saving||disabled||!attachment} onClick={()=>save(true)}><BiTrash aria-hidden="true"/>Remove</button>
   <button type="button" className="settings-primary-button" disabled={saving||disabled||(!file&&!attachment)} onClick={()=>save(false)}><BiSave aria-hidden="true"/>{saving?'Saving…':'Save '+label.toLowerCase()}</button>
  </div>
 </article>;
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
 return <section className="business-branding-section" aria-labelledby="business-branding-heading">
  <div className="business-branding-heading"><h3 id="business-branding-heading">Business branding</h3>
  <p>Manage your logo and business profile photograph independently. Approved images can appear on your published website. Reload to renew saved previews.</p></div>
  <div className="business-branding-grid">
   {['logo','profile'].map(slot=><BrandingImage key={slot} slot={slot} label={slot==='logo'?'Business logo':'Business profile image'} attachment={data.attachments?.find(a=>a.slot===slot)} onSaved={attachments=>setData(current=>({...current,attachments:[...(current.attachments??[]).filter(a=>a.slot!==slot),...(attachments??[]).filter(a=>a.slot===slot)]}))} disabled={false}/>)}
  </div>
 </section>;
}
