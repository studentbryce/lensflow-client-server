import { useEffect, useRef, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { useAuth } from '../../context/authStore';
import { supabase } from '../../lib/supabaseClient';
import { adminIdentity } from '../../services/administratorApi';
import { administratorAccess } from '../../lib/adminPresentation.js';
import AdminWorkspace from './AdminWorkspace';
import './AdminPortal.css';

function LoginForm({signIn}) {
  const [email,setEmail]=useState('');
  const [password,setPassword]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const lock=useRef(false);
  async function submit(event){
    event.preventDefault();if(lock.current)return;
    lock.current=true;setBusy(true);setError('');
    try{const result=await signIn(email,password);if(result.error)throw result.error;}
    catch{setError('Unable to sign in. Check your administrator credentials.');}
    finally{setPassword('');setBusy(false);lock.current=false;}
  }
  return <form className="admin-form" onSubmit={submit}><h2>Administrator sign in</h2><label>Email<input type="email" autoComplete="username" required value={email} onChange={e=>setEmail(e.target.value)} disabled={busy}/></label><label>Password<input type="password" autoComplete="current-password" required value={password} onChange={e=>setPassword(e.target.value)} disabled={busy}/></label>{error&&<p role="alert">{error}</p>}<button disabled={busy} className="primary-button">{busy?'Signing in…':'Sign in'}</button><p>Access is by invitation from a trusted platform operator. No public administrator registration.</p><Link to="/login">Regular LensFlow sign in</Link></form>;
}
function MfaPanel({onVerified}) {
  const [factors,setFactors]=useState(null);
  const [enrollment,setEnrollment]=useState(null);
  const [selected,setSelected]=useState('');
  const [code,setCode]=useState('');
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [retry,setRetry]=useState(0);
  const lock=useRef(false);
  useEffect(()=>{
    let active=true;
    supabase.auth.mfa.listFactors().then(({data,error})=>{
      if(!active)return;
      if(error){setError('Unable to load authenticator factors.');return;}
      const verified=data?.totp??[];
      setFactors(verified);setSelected(verified[0]?.id??'');
    }).catch(()=>{if(active)setError('Unable to load authenticator factors.');});
    return()=>{active=false;};
  },[retry]);
  async function action(fn){
    if(lock.current)return;
    lock.current=true;setBusy(true);setError('');
    try{await fn();}catch{setError('Authenticator operation failed. Check the code or try again.');}
    finally{lock.current=false;setBusy(false);}
  }
  function enroll(){return action(async()=>{
    const {data,error}=await supabase.auth.mfa.enroll({factorType:'totp',friendlyName:'LensFlow administrator '+Date.now()});
    if(error||!data?.id||!data?.totp?.secret)throw new Error();
    setEnrollment({id:data.id,secret:data.totp.secret});setSelected(data.id);
  });}
  function verify(event){event.preventDefault();return action(async()=>{
    const {error}=await supabase.auth.mfa.challengeAndVerify({factorId:selected,code:code.trim()});
    if(error)throw error;
    setCode('');setEnrollment(null);onVerified();
  });}
  function cancel(){return action(async()=>{
    const {error}=await supabase.auth.mfa.unenroll({factorId:enrollment.id});
    if(error)throw error;
    setEnrollment(null);setSelected('');setCode('');setRetry(n=>n+1);
  });}
  return <section className="admin-card"><h2>Authenticator verification</h2><p>Multi-factor authentication is required before opening the administrator workspace.</p>
    {factors===null&&<button className="secondary-button" onClick={()=>setRetry(n=>n+1)}>Retry factor lookup</button>}
    {factors?.length===0&&!enrollment&&<button className="primary-button" onClick={enroll} disabled={busy}>Set up authenticator</button>}
    {enrollment&&<><p>Add a time-based account in your authenticator app using this setup key. Keep this key private.</p><code className="admin-secret">{enrollment.secret}</code><button className="secondary-button" onClick={cancel} disabled={busy}>Cancel setup</button></>}
    {!!factors?.length&&!enrollment&&<label>Authenticator<select value={selected} onChange={e=>setSelected(e.target.value)}>{factors.map(f=><option key={f.id} value={f.id}>{f.friendly_name||'Authenticator'}</option>)}</select></label>}
    {selected&&<form className="admin-form" onSubmit={verify}><label>Six-digit verification code<input required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code} onChange={e=>setCode(e.target.value)} disabled={busy}/></label><button className="primary-button" disabled={busy}>Verify authenticator</button></form>}
    {error&&<p role="alert">{error}</p>}
  </section>;
}
export default function AdminPortal(){
  const {session,user,status,signIn,signOut}=useAuth();
  const token=session?.access_token;
  const [check,setCheck]=useState(null);
  const [retry,setRetry]=useState(0);
  const [logoutError,setLogoutError]=useState('');
  const current=check?.token===token&&check?.retry===retry;
  useEffect(()=>{
    if(!token||status==='recovery')return;
    const controller=new AbortController();
    adminIdentity(token,controller.signal).then(identity=>{if(!controller.signal.aborted)setCheck({token,retry,identity});}).catch(error=>{if(!controller.signal.aborted)setCheck({token,retry,error:error.message});});
    return()=>controller.abort();
  },[token,retry,status]);
  async function logout(){try{const result=await signOut();if(result?.error)throw result.error;}catch{setLogoutError('Unable to sign out. Try again.');}}
  if(status==='recovery')return <Navigate to="/reset-password" replace/>;
  const access=current?administratorAccess(check?.identity,user?.id):'loading';
  return <div className="admin-portal"><header className="admin-top"><div><strong>LensFlow</strong><span>Platform administration</span></div>{token&&<button className="secondary-button" onClick={logout}>Sign out</button>}</header>{logoutError&&<p role="alert">{logoutError}</p>}
    {!token?(status==='initializing'?<p role="status">Checking session…</p>:<div className="admin-gate"><LoginForm signIn={signIn}/></div>):
    access==='loading'?<p role="status">Checking administrator access…</p>:
    access==='denied'?<section className="admin-card admin-gate"><h2>Administrator access unavailable</h2><p role="alert">{check?.error||'This account is not authorised for platform administration.'}</p><button className="secondary-button" onClick={()=>setRetry(n=>n+1)}>Retry</button> <Link to="/">Return to LensFlow</Link></section>:
    access==='mfa'?<div className="admin-gate"><MfaPanel key={user.id} onVerified={()=>setRetry(n=>n+1)}/></div>:
    <AdminWorkspace key={user.id} token={token} email={user.email}/>}
  </div>;
}
