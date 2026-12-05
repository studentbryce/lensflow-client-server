import { useEffect, useRef, useState } from 'react';
import { BiCreditCard, BiCheck, BiMinus, BiRefresh } from 'react-icons/bi';
import { useAuth } from '../../context/authStore';
import { getSubscription, getSubscriptionUsage, redeemSubscriptionInvitation } from '../../services/subscriptionApi';
import { clearPendingInvitation, readPendingInvitation, normalizeInvitation, formatResourceValue, resourceLabels } from '../../lib/subscriptionPresentation.js';
import './Subscription.css';

const plans=[
 ['Free',0,1,5,3,3,10,10],['Starter',19,50,50,15,25,100,50],
 ['Professional',39,250,250,50,100,500,250],['Studio',79,1000,1000,100,500,2000,1000],
];
const statusLabels={available:'Available',approaching_limit:'Approaching limit',at_limit:'At limit',over_limit:'Over limit',unknown:'Not measured'};
const sourceLabels={free:'Free account',complimentary:'Complimentary access',grandfathered:'Grandfathered access',uat:'UAT access',synthetic:'Development access',paid:'Paid subscription'};
const titleCase=value=>value?value[0].toUpperCase()+value.slice(1):'Unknown';
const date=value=>value?new Date(value).toLocaleString('en-NZ',{dateStyle:'medium',timeStyle:'short'}):'No scheduled expiry';

export default function Subscription() {
  const {user,session}=useAuth();
  const token=session?.access_token;
  const [code,setCode]=useState(()=>{try{return readPendingInvitation(window.sessionStorage,user?.email);}catch{return '';}});
  const [snapshot,setSnapshot]=useState(null);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [retry,setRetry]=useState(0);
  const [busy,setBusy]=useState(false);
  const lock=useRef(false);
  const ready=snapshot?.retry===retry;
  useEffect(()=>{
    const controller=new AbortController();
    const options={accessToken:token,signal:controller.signal};
    Promise.all([getSubscription(options),getSubscriptionUsage(options)]).then(([plan,usage])=>{
      if(controller.signal.aborted)return;
      if(!plan?.data||!usage?.data)throw new Error('Missing subscription details.');
      if(plan.data.plan_code!==usage.data.plan_code||plan.data.assignment_source!==usage.data.assignment_source)throw new Error('Your plan changed. Refresh to load the latest usage.');
      setSnapshot({retry,plan:plan.data,usage:usage.data});
    }).catch(err=>{if(!controller.signal.aborted)setSnapshot({retry,error:err.message||'Unable to load subscription.'});});
    return ()=>controller.abort();
  },[retry,token]);
  // Navigation back to this page reloads usage; returning to a visible tab
  // also refreshes the current committed snapshot without polling.
  useEffect(()=>{
    const refresh=()=>{if(document.visibilityState==='visible'&&!lock.current)setRetry(n=>n+1);};
    document.addEventListener('visibilitychange',refresh);
    window.addEventListener('focus',refresh);
    return ()=>{document.removeEventListener('visibilitychange',refresh);window.removeEventListener('focus',refresh);};
  },[]);
  async function redeem(event) {
    event.preventDefault();
    if(lock.current)return;
    setError('');setNotice('');
    try {
      const value=normalizeInvitation(code);
      if(!value)throw new Error('Enter an invitation code.');
      lock.current=true;setBusy(true);
      const result=await redeemSubscriptionInvitation(value,{accessToken:token});
      if(!['redeemed','already_redeemed'].includes(result?.data?.outcome))throw new Error('Unable to confirm redemption.');
      try{clearPendingInvitation(window.sessionStorage);}catch{/* storage unavailable */}setCode('');
      setNotice(result.data.outcome==='redeemed'?'Invitation redeemed. Your plan has been updated.':'This invitation has already been redeemed. Current plan details are shown below.');
      setRetry(n=>n+1);
    } catch(err){setError(err.message||'Unable to redeem invitation.');}
    finally{lock.current=false;setBusy(false);}
  }
  const plan=ready?snapshot.plan:null;
  const usage=ready?snapshot.usage:null;
  return <div className="subscription-page" aria-busy={!ready}>
    <header className="subscription-heading"><div><p className="page-eyebrow">LensFlow · Settings</p><h1>Subscription</h1><p className="page-description">Manage your plan, resource allowance and invitation access.</p></div><button className="secondary-button" type="button" onClick={()=>setRetry(n=>n+1)} disabled={!ready||busy}><BiRefresh aria-hidden="true" /> Refresh usage</button></header>
    {!ready&&<section className="subscription-card" role="status" aria-label="Loading subscription">{Array.from({length:5},(_,i)=><div className="subscription-skeleton" key={i}/>)}</section>}
    {ready&&snapshot.error&&<section className="subscription-card" role="alert"><h2>Unable to load subscription</h2><p>{snapshot.error}</p><button type="button" className="secondary-button" onClick={()=>setRetry(n=>n+1)}>Try again</button></section>}
    {plan&&usage&&<>
      <section className="subscription-card subscription-current">
        <div className="subscription-plan-identity"><span className="subscription-heading-icon"><BiCreditCard aria-hidden="true" /></span><div><p className="page-eyebrow">Current plan</p><h2>{titleCase(plan.plan_code)}</h2><p>{sourceLabels[plan.assignment_source]??'Subscription access'}</p></div></div>
        <div className="subscription-billing"><strong>{plan.billing_required?'Billing required':'No subscription payment required'}</strong><p>{date(plan.expires_at)}</p></div>
        {plan.resolution_reason!=='assigned'&&<p role="status">Your effective plan is Free because the prior assignment is unavailable ({plan.resolution_reason.replaceAll('_',' ')}). Existing records are retained.</p>}
      </section>
      <section className="subscription-card"><h2>Resource usage</h2><div className="subscription-grid">
        {Object.entries(resourceLabels).map(([key,label])=>{
          const metric=usage.resources?.[key];if(!metric)return null;
          const unknown=metric.used==null;
          const pct=metric.utilisation_percent;
          const pendingOnly=key==='storage_bytes'&&metric.accounting_model==='retained_media_v2'&&metric.pending_upload_bytes>0&&metric.remaining===0&&metric.used<metric.limit;
          return <article className="subscription-metric" key={key}><div className="subscription-line"><h3>{label}</h3><span className={'subscription-status '+metric.status}>{pendingOnly?'Upload capacity allocated':statusLabels[metric.status]??'Unknown'}</span></div>
            <p className="subscription-amount"><strong>{formatResourceValue(key,metric.used)}</strong> / {formatResourceValue(key,metric.limit)}</p>
            {!unknown&&pct!=null&&<progress aria-label={label+' usage'} max={100} value={Math.min(100,Math.max(0,pct))} className={metric.status}/>}
            <p>{unknown?'Storage inventory is pending; remaining capacity is unknown.':formatResourceValue(key,metric.remaining)+(key==='storage_bytes'?' available for new uploads':' remaining')}</p>
            {key==='storage_bytes'&&metric.accounting_model==='retained_media_v2'&&!unknown&&<>
              {metric.pending_upload_bytes>0&&<p className="subscription-pending-upload" role="status">{formatResourceValue(key,metric.pending_upload_bytes)} uploading (not yet stored)</p>}
              <small>Only saved media counts toward used storage. Temporary processing copies are not included.</small>
            </>}
            {key==='monthly_bookings'&&metric.resets_at&&<small>Resets {date(metric.resets_at)} (local time)</small>}
          </article>;
        })}
      </div></section>
      <section className="subscription-card"><h2>Plan entitlements</h2><p>These are your subscription permissions. Some features are planned for later releases and are not yet available.</p><div className="subscription-grid subscription-features">
        {Object.entries(plan.features??{}).map(([key,allowed])=><div className="subscription-line" key={key}><span>{titleCase(key.replaceAll('_',' '))}</span><strong className={'subscription-feature-status '+(allowed?'included':'excluded')}>{allowed?<BiCheck aria-hidden="true" />:<BiMinus aria-hidden="true" />}{allowed?'Included':'Not included'}</strong></div>)}
      </div></section>
    </>}
    {notice&&<p role="status" className="subscription-notice">{notice}</p>}
    {plan?.plan_code==='free'&&<section className="subscription-card"><h2>Redeem an invitation</h2><p>Have a complimentary or testing invitation? Apply it here. No payment card is required.</p>
      <form className="subscription-form" onSubmit={redeem}><label htmlFor="subscription-code">Invitation code</label><input id="subscription-code" type="password" autoComplete="off" spellCheck={false} maxLength={64} value={code} onChange={e=>setCode(e.target.value)} required disabled={busy}/>
        {error&&<p role="alert" className="subscription-error">{error}</p>}
        <div className="subscription-actions"><button type="submit" className="primary-button" disabled={busy}>{busy?'Redeeming…':'Redeem invitation'}</button><button type="button" className="secondary-button" disabled={busy} onClick={()=>{try{clearPendingInvitation(window.sessionStorage);}catch{/* storage unavailable */}setCode('');setError('');}}>Clear code</button></div>
      </form></section>}
    <section className="subscription-card"><h2>Compare plans</h2><p>Illustrative development plans and indicative NZD monthly prices. Paid checkout is not available yet; actual entitlements are shown above.</p>
      <div className="subscription-table-wrap"><table><thead><tr><th>Allowance</th>{plans.map(p=><th key={p[0]} className={plan?.plan_code===p[0].toLowerCase()?'is-current':undefined}>{p[0]}{plan?.plan_code===p[0].toLowerCase()&&<small>Current plan</small>}</th>)}</tr></thead><tbody>
        {['Indicative monthly price (NZD)','Storage (GB)','Clients','Active services','Galleries','Monthly bookings','Portfolio items'].map((label,i)=><tr key={label}><th scope="row">{label}</th>{plans.map(p=><td key={p[0]} className={plan?.plan_code===p[0].toLowerCase()?'is-current':undefined}>{i===0?'$'+p[i+1]:p[i+1].toLocaleString('en-NZ')}</td>)}</tr>)}
      </tbody></table></div>
    </section>
  </div>;
}
