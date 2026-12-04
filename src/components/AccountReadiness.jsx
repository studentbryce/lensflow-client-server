import { useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { useAuth } from '../context/authStore';
import LoadingScreen from './LoadingScreen';
import '../pages/public/Login.css';

const messages = {
  password_signin_required: ['Password sign-in required', 'Sign out of this session and sign in with your password to access LensFlow. If you have just confirmed your email, your account setup will continue after signing in.'],
  verification_required: ['Verify your email', 'Confirm your email address, then retry account setup.'],
  setup_required: ['Account setup required', 'Your LensFlow account is not ready yet. Retry setup or contact support if the problem persists.'],
  unavailable: ['Account temporarily unavailable', 'LensFlow could not check your account. Please try again.'],
  session_invalid: ['Session verification failed', 'Your session could not be verified. Retry or sign out and sign in again.'],
};

export default function AccountReadiness() {
  const {status, accountError, retryAccount, signOut} = useAuth();
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  async function logout() {
    if(busy)return;
    setBusy(true);setError('');
    try {
      const result=await signOut();
      if(result?.error)setError('Unable to sign out. Please try again.');
    } catch {
      setError('Unable to sign out. Please try again.');
    } finally {setBusy(false);}
  }
  if(status==='recovery')return <Navigate to="/reset-password" replace />;
  if(status==='initializing'||status==='provisioning'||status==='ready')return <LoadingScreen />;
  const [heading,description]=messages[status]??messages.unavailable;
  return <main className="login-page">
    <section className="login-card">
      <div className="login-heading"><p className="login-eyebrow">Account access</p><h1>{heading}</h1><p role="status">{accountError==='PHOTOGRAPHER_UNAVAILABLE'?'Your selected photographer is not currently accepting new client accounts. Retry when they are available.':description}</p></div>
      {error&&<p className="login-error" role="alert">{error}</p>}
      <div className="login-form">
        {status!=='password_signin_required' && <button type="button" className="login-submit" disabled={busy} onClick={retryAccount}>Retry account setup</button>}
        <button type="button" className="login-back" disabled={busy} onClick={logout}>{busy?'Signing out…':'Sign out'}</button>
        <Link to="/forgot-password">Need help signing in?</Link>
      </div>
    </section>
  </main>;
}
