import { BiHomeAlt, BiGroup, BiCreditCard, BiReceipt, BiCollection, BiTime, BiCog, BiRefresh } from 'react-icons/bi';
import { useEffect,useRef,useState } from 'react';
import { adminList,adminPlans,adminUsage,adminMutation } from '../../services/administratorApi';
import { optionalGrantDays,invitationDeadline,invitationStatus } from '../../lib/adminPresentation.js';
import { resourceLabels,formatResourceValue } from '../../lib/subscriptionPresentation.js';
const tabs=['Dashboard','Photographers','Subscriptions','Invitations','Plans','Activity','Settings'];
const tabIcons={Dashboard:BiHomeAlt,Photographers:BiGroup,Subscriptions:BiCreditCard,Invitations:BiReceipt,Plans:BiCollection,Activity:BiTime,Settings:BiCog};
const descriptions={Dashboard:'View subscription distribution and invitation activity.',Photographers:'Browse photographer accounts and review their resource usage.',Subscriptions:'Manage complimentary, grandfathered and testing access.',Invitations:'Create and manage non-billed subscription invitations.',Plans:'Review the published subscription catalogue and entitlements.',Activity:'Review recorded platform administration operations.',Settings:'Review your administrator account and authentication status.'};
const sources=['complimentary','grandfathered','uat','synthetic'];
const names=['starter','professional','studio'];
const date=v=>v?new Date(v).toLocaleString('en-NZ'):'—';
const label=v=>String(v??'').replaceAll('_',' ');
function GrantFields({form,setForm}){
 const update=(key,value)=>setForm(old=>({...old,[key]:value}));
 return <><label>Plan<select value={form.plan_code} onChange={e=>update('plan_code',e.target.value)}>{names.map(v=><option key={v}>{v}</option>)}</select></label><label>Assignment type<select value={form.assignment_source} onChange={e=>update('assignment_source',e.target.value)}>{sources.map(v=><option key={v}>{v}</option>)}</select></label><label>Grant duration in days (blank = indefinite)<input type="number" min="1" max="3650" value={form.days} onChange={e=>update('days',e.target.value)}/></label><label>Reason (required)<textarea required maxLength={500} value={form.reason} onChange={e=>update('reason',e.target.value)}/></label></>;
}
const initialGrant={plan_code:'professional',assignment_source:'complimentary',days:'',reason:''};
function grantArgs(form){return {plan_code:form.plan_code,assignment_source:form.assignment_source,grant_duration_days:optionalGrantDays(form.days),reason:form.reason.trim()};}
export default function AdminWorkspace({token,email}){
 const [tab,setTab]=useState('Dashboard');
 const [offset,setOffset]=useState(0);
 const [retry,setRetry]=useState(0);
 const [snapshot,setSnapshot]=useState(null);
 const [selected,setSelected]=useState(null);
 const [usage,setUsage]=useState(null);
 const [form,setForm]=useState(initialGrant);
 const [invite,setInvite]=useState({label:'',recipient_email:'',max_redemptions:'1',redeem_before:''});
 const [search,setSearch]=useState('');
 const [revokeReason,setRevokeReason]=useState('');
 const [busy,setBusy]=useState(false);
 const [message,setMessage]=useState('');
 const [error,setError]=useState('');
 const [issued,setIssued]=useState('');
 const lock=useRef(false);
 const requestKey=tab+':'+offset+':'+retry;
 const ready=snapshot?.key===requestKey&&snapshot?.token===token;
 useEffect(()=>{
  const controller=new AbortController();
  async function load(){
   let data;
   if(tab==='Dashboard'){const [photographers,invitations]=await Promise.all([adminList('photographers',token,0,controller.signal),adminList('invitations',token,0,controller.signal)]);data={photographers,invitations};}
   else if(tab==='Photographers'||tab==='Subscriptions')data=await adminList('photographers',token,offset,controller.signal);
   else if(tab==='Invitations')data=await adminList('invitations',token,offset,controller.signal);
   else if(tab==='Activity')data=await adminList('activity',token,offset,controller.signal);
   else if(tab==='Plans')data=await adminPlans(token,controller.signal);
   else data=[];
   if(!controller.signal.aborted)setSnapshot({key:requestKey,token,data});
  }
  load().catch(e=>{if(!controller.signal.aborted)setSnapshot({key:requestKey,token,error:e.message});});
  return()=>controller.abort();
 },[tab,offset,requestKey,token]);
 useEffect(()=>{
  if(!selected||!['Photographers','Subscriptions'].includes(tab))return;
  const controller=new AbortController();
  adminUsage(selected.photographer_id,token,controller.signal).then(data=>{if(!controller.signal.aborted)setUsage({id:selected.photographer_id,token,retry,data});}).catch(e=>{if(!controller.signal.aborted)setUsage({id:selected.photographer_id,token,retry,error:e.message});});
  return()=>controller.abort();
 },[selected,tab,token,retry]);
 function switchTab(value){setTab(value);setOffset(0);setSelected(null);setIssued('');setError('');setMessage('');setSearch('');setForm(initialGrant);setRevokeReason('');}
 async function mutate(action,success){
  if(lock.current)return;
  lock.current=true;setBusy(true);setError('');setMessage('');setIssued('');
  try{const result=await action();if(result?.code)setIssued(result.code);setMessage(success);setRetry(n=>n+1);setForm(initialGrant);setRevokeReason('');}
  catch(e){setError(e.message||'Operation failed. Refresh before retrying.');}
  finally{lock.current=false;setBusy(false);}
 }
 const op=reason=>({operation_key:crypto.randomUUID(),reason:reason.trim()});
 function assign(e){e.preventDefault();if(!selected)return;void mutate(()=>adminMutation('/photographers/'+selected.photographer_id+'/subscription',token,{...grantArgs(form),...op(form.reason)},'PUT'),'Subscription assignment updated.');}
 function revoke(e){e.preventDefault();if(!selected||!window.confirm('Return this photographer to Free? Existing records are retained.'))return;void mutate(()=>adminMutation('/photographers/'+selected.photographer_id+'/subscription/revoke',token,op(revokeReason)),'Subscription returned to Free.');}
 function create(e){e.preventDefault();void mutate(()=>adminMutation('/invitations',token,{...grantArgs(form),...op(form.reason),label:invite.label.trim(),recipient_email:invite.recipient_email.trim()||null,max_redemptions:Number(invite.max_redemptions),redeem_before:invitationDeadline(invite.redeem_before)}),'Invitation created. Copy the code before leaving this screen.');}
 function revokeInvite(id){if(!revokeReason.trim()){setError('Enter a revocation reason first.');return;}if(!window.confirm('Revoke this invitation? Existing grants will not be revoked.'))return;void mutate(()=>adminMutation('/invitations/'+id+'/revoke',token,op(revokeReason)),'Invitation revoked.');}
 const data=ready?snapshot.data:null;
 const page=Array.isArray(data)?data:[];
 const filtered=page.filter(p=>[p.business_name,p.email,p.photographer_id].some(v=>String(v??'').toLowerCase().includes(search.toLowerCase())));
 const detail=usage?.id===selected?.photographer_id&&usage?.token===token&&usage?.retry===retry?usage:null;
 return <div className="admin-layout"><nav className="admin-nav" aria-label="Administrator navigation"><p className="admin-nav-heading">Workspace</p>{tabs.map(t=>{const Icon=tabIcons[t];return <button type="button" key={t} aria-current={t===tab?'page':undefined} onClick={()=>switchTab(t)} disabled={busy}><Icon aria-hidden="true" />{t}</button>;})}</nav><main className="admin-main"><header className="admin-heading"><div><p className="page-eyebrow">LensFlow · Administration</p><h1>{tab}</h1><p className="page-description">{descriptions[tab]}</p></div><button className="secondary-button" onClick={()=>setRetry(n=>n+1)} disabled={busy}><BiRefresh aria-hidden="true" /> Refresh</button></header>
 {error&&<p className="admin-error" role="alert">{error}</p>}{message&&<p className="admin-notice" role="status">{message}</p>}
 {!ready&&<section className="admin-card" role="status" aria-label="Loading administrator data">{Array.from({length:4},(_,i)=><div className="admin-skeleton" key={i} />)}</section>}{ready&&snapshot.error&&<p role="alert">{snapshot.error}</p>}
 {tab==='Dashboard'&&data&&<div className="admin-grid"><section className="admin-card"><h2>Photographers</h2><strong className="admin-number">{data.photographers.length}{data.photographers.length===50?'+':''}</strong><p>Accounts in first page (up to 50)</p><div className="admin-distribution">{['free',...names].map(p=><div className="admin-distribution-row" key={p}><span>{label(p)}</span><strong>{data.photographers.filter(x=>x.entitlements?.plan_code===p).length}</strong></div>)}</div><button className="secondary-button" onClick={()=>switchTab('Photographers')}>Manage photographers</button></section><section className="admin-card"><h2>Invitations</h2><strong className="admin-number">{data.invitations.filter(i=>invitationStatus(i)==='Available').length}</strong><p>Available in first page (up to 50)</p><button className="secondary-button" onClick={()=>switchTab('Invitations')}>Manage invitations</button></section></div>}
 {['Photographers','Subscriptions'].includes(tab)&&data&&<><section className="admin-card"><label>Search current page<input type="search" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Business name or email"/></label><div className="admin-table"><table><thead><tr><th>Business</th><th>Email</th><th>Plan</th><th>Assignment</th><th>Action</th></tr></thead><tbody>{filtered.map(p=><tr key={p.photographer_id}><td>{p.business_name}</td><td>{p.email}</td><td><span className="admin-pill">{p.entitlements?.plan_code}</span></td><td>{label(p.entitlements?.assignment_source)}</td><td><button className="secondary-button" disabled={busy} onClick={()=>{setSelected(p);setForm(initialGrant);setRevokeReason('');}}>Manage</button></td></tr>)}</tbody></table></div>{!filtered.length&&<p>No matching accounts.</p>}</section>
 {selected&&<section className="admin-card"><h2>{selected.business_name}</h2><p>{selected.email}</p>{detail?.error&&<p role="alert">{detail.error}</p>}{detail?.data&&<><p>Effective plan: {detail.data.plan_code} · {label(detail.data.assignment_source)}</p><div className="admin-grid">{Object.entries(detail.data.resources??{}).map(([k,m])=><div className="admin-resource" key={k}><strong>{resourceLabels[k]??k}</strong><p>{formatResourceValue(k,m.used)} / {formatResourceValue(k,m.limit)} · {label(m.status)}</p></div>)}</div></>}
 <form className="admin-form" onSubmit={assign}><h3>Assign non-billed access</h3><fieldset disabled={busy}><GrantFields form={form} setForm={setForm}/><button className="primary-button">Assign plan</button></fieldset></form>
 <form className="admin-form" onSubmit={revoke}><h3>Revert to Free</h3><label>Reason<textarea required maxLength={500} value={revokeReason} onChange={e=>setRevokeReason(e.target.value)} disabled={busy}/></label><button className="secondary-button" disabled={busy}>Revoke grant</button></form></section>}</>}
 {tab==='Invitations'&&<><section className="admin-card"><h2>Create invitation</h2><form className="admin-form" onSubmit={create}><fieldset disabled={busy}><label>Label<input required maxLength={120} value={invite.label} onChange={e=>setInvite(v=>({...v,label:e.target.value}))}/></label><GrantFields form={form} setForm={setForm}/><label>Recipient email (optional)<input type="email" value={invite.recipient_email} onChange={e=>setInvite(v=>({...v,recipient_email:e.target.value}))}/></label><label>Maximum redemptions<input type="number" min="1" max="1000" required value={invite.max_redemptions} onChange={e=>setInvite(v=>({...v,max_redemptions:e.target.value}))}/></label><label>Redeem before (local time)<input type="datetime-local" required value={invite.redeem_before} onChange={e=>setInvite(v=>({...v,redeem_before:e.target.value}))}/></label><button className="primary-button">Generate code</button></fieldset></form>{issued&&<div className="admin-card"><strong>One-time invitation code</strong><code className="admin-secret">{issued}</code><button className="secondary-button" onClick={()=>navigator.clipboard.writeText(issued).then(()=>setMessage('Code copied.')).catch(()=>setError('Copy failed; select the code manually.'))}>Copy code</button> <button className="secondary-button" onClick={()=>setIssued('')}>Hide code</button></div>}</section>
 {data&&<section className="admin-card"><h2>Issued invitations</h2><label>Revocation reason<input maxLength={500} value={revokeReason} onChange={e=>setRevokeReason(e.target.value)}/></label><div className="admin-table"><table><thead><tr><th>Label</th><th>Plan / type</th><th>Recipient</th><th>Redemptions</th><th>Redeem before</th><th>Status</th><th>Action</th></tr></thead><tbody>{page.map(i=><tr key={i.invite_id}><td>{i.label}</td><td>{i.plan_code} / {label(i.assignment_source)}</td><td>{i.recipient_email||'Any eligible photographer'}</td><td>{i.redemptions} / {i.max_redemptions}</td><td>{date(i.redeem_before)}</td><td><span className={'admin-pill '+invitationStatus(i).toLowerCase()}>{invitationStatus(i)}</span></td><td><button className="secondary-button" disabled={busy||!!i.revoked_at} onClick={()=>revokeInvite(i.invite_id)}>Revoke</button></td></tr>)}</tbody></table></div></section>}</>}
 {tab==='Plans'&&data&&<div className="admin-grid">{page.map(p=><section className="admin-card" key={p.plan_version_id}><h2>{p.display_name}</h2><p>Version {p.version_number}</p><div className="admin-plan-list">{Object.entries(p.entitlements??{}).map(([k,v])=><p key={k}>{resourceLabels[k]??label(k)}: <strong>{typeof v==='boolean'?(v?'Included':'Not included'):formatResourceValue(k,v)}</strong></p>)}</div></section>)}</div>}
 {tab==='Activity'&&data&&<section className="admin-card admin-table"><table><thead><tr><th>Date</th><th>Event</th><th>Actor</th><th>Target</th><th>Reason</th></tr></thead><tbody>{page.map(a=><tr key={a.event_id}><td>{date(a.created_at)}</td><td>{label(a.event_type)}</td><td>{a.actor_kind} {a.actor_user_id}</td><td>{a.target_id}</td><td>{a.reason}</td></tr>)}</tbody></table>{!page.length&&<p>No activity yet.</p>}</section>}
 {tab==='Settings'&&<section className="admin-card"><h2>Administrator account</h2><p>{email}</p><p>Verified administrator session · MFA verified</p><p>Administrator membership and account recovery are managed by the trusted platform operator. No billing or private gallery access is provided here.</p></section>}
 {['Photographers','Subscriptions','Invitations','Activity'].includes(tab)&&data&&<div className="admin-pagination"><button className="secondary-button" disabled={offset===0||busy} onClick={()=>{setOffset(n=>n-50);setSelected(null);}}>Previous</button><span>Page {offset/50+1}</span><button className="secondary-button" disabled={page.length<50||busy} onClick={()=>{setOffset(n=>n+50);setSelected(null);}}>Next</button></div>}
 </main></div>;
}
