import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { supabase } from "../../lib/supabaseClient";
import { registerAccount, resendRegistration, MIN_SIGNUP_PASSWORD, CONFIRMATION_MESSAGE } from "../../lib/registration";
import { apiGetPublicPhotographers } from "../../services/publicWebsiteApi";
import "./Login.css";
import brandLogo from "../../assets/images/Lensflow_brand_logo-transparent.png";

export default function SignUp() {
  const location = useLocation();
  const params = new URLSearchParams(location.state?.from?.search || "");
  const [photographerId, setPhotographerId] = useState(params.get("photographer") || "");
  const [photographers, setPhotographers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [retry, setRetry] = useState(0);
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const lock = useRef(false);
  const [resendMessage, setResendMessage] = useState("");
  const [confirmationEmail, setConfirmationEmail] = useState("");
  const [confirmationTarget, setConfirmationTarget] = useState(null);
  const [resendAfter, setResendAfter] = useState(0);
  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true); setLoadError("");
      try {
        const data = await apiGetPublicPhotographers();
        if (active) setPhotographers(data || []);
      } catch { if (active) setLoadError("Unable to load photographers. Please try again."); }
      finally { if (active) setLoading(false); }
    }
    load(); return () => { active = false; };
  }, [retry]);

  async function submit(event) {
    event.preventDefault();
    if (lock.current) return;
    setError("");
    if (!photographers.some(item => item.photographer_id === photographerId)) { setError("Please select an available photographer."); return; }
    lock.current = true;
    setSaving(true);
    try {
      const input = {role: "client", firstName, lastName, email, password, confirm, photographerId, serviceId: params.get("photographer") === photographerId ? params.get("service") : null};
      const result = await registerAccount(supabase.auth, input, window.location.origin);
      if (!result.confirmationRequired) {
        window.location.assign(result.destination);
        return;
      }
      setConfirmationEmail(result.email);
      setConfirmationTarget({ photographerId, serviceId: input.serviceId });
      setResendAfter(Date.now()+60000);
      setMessage(CONFIRMATION_MESSAGE);
      setPassword("");
      setConfirm("");
    } catch (err) {
      setError(err.message);
    } finally {
      lock.current = false;
      setSaving(false);
    }
  }

  async function resend() {
    if (lock.current || !confirmationTarget) return;
    if (Date.now() < resendAfter) {
      setResendMessage("Please wait at least 60 seconds between confirmation requests.");
      return;
    }
    lock.current = true;
    setSaving(true);
    setResendMessage("");
    try {
      const response = await resendRegistration(supabase.auth, confirmationEmail, window.location.origin, "client", confirmationTarget.photographerId, confirmationTarget.serviceId);
      setResendMessage(response);
    } catch (err) {
      setResendMessage(err.message);
    } finally {
      setResendAfter(Date.now()+60000);
      lock.current = false;
      setSaving(false);
    }
  }

  return <main className="login-page">
      <button
        type="button"
        className="login-logo"
      >
        <span >
          <Link to="/">
          <img className="login-logo-img" src={brandLogo} alt="LensFlow" />
          </Link>
        </span>

      </button>

    <section className="login-card">
      <div className="login-heading"><p className="login-eyebrow">Your photography journey</p><h1>Create a client account</h1><p>Book sessions and access your galleries and invoices.</p></div>
      {message ? <div className="login-success"><p role="status">{message}</p><p>Check your spam folder if the message does not arrive.</p><button type="button" className="login-back" onClick={resend} disabled={saving}>{saving ? "Sending…" : "Resend confirmation email"}</button>{resendMessage && <p role="status">{resendMessage}</p>}</div> : loading ? <p role="status">Loading photographers…</p> : loadError ? <div role="alert"><p>{loadError}</p><button type="button" onClick={() => setRetry((value) => value + 1)}>Try again</button></div> : photographers.length === 0 ? <p>No photographers are accepting online sign-ups yet. Please contact your photographer for access.</p> : <form className="login-form" onSubmit={submit}>
        <div className="login-field"><label htmlFor="signup-first">First name</label><input id="signup-first" autoComplete="given-name" required maxLength={100} value={firstName} onChange={(event) => setFirstName(event.target.value)} disabled={saving} /></div>
        <div className="login-field"><label htmlFor="signup-last">Last name</label><input id="signup-last" autoComplete="family-name" required maxLength={100} value={lastName} onChange={(event) => setLastName(event.target.value)} disabled={saving} /></div>
        <div className="login-field"><label htmlFor="signup-photographer">Your photographer</label><select id="signup-photographer" required value={photographerId} onChange={(event) => setPhotographerId(event.target.value)} disabled={saving}><option value="">Select your photographer</option>{photographers.map((item) => <option key={item.photographer_id} value={item.photographer_id}>{item.business_name}</option>)}</select><small className="login-field-note">Only photographers with a published LensFlow website are available for online client signup.</small></div>
        <div className="login-field"><label htmlFor="signup-email">Email</label><input id="signup-email" type="email" autoComplete="email" required maxLength={255} value={email} onChange={(event) => setEmail(event.target.value)} disabled={saving} /></div>
        <div className="login-field"><label htmlFor="signup-password">Password (at least 12 characters)</label><input id="signup-password" type="password" autoComplete="new-password" required minLength={MIN_SIGNUP_PASSWORD} value={password} onChange={(event) => setPassword(event.target.value)} disabled={saving} /></div>
        <div className="login-field"><label htmlFor="signup-confirm">Confirm password</label><input id="signup-confirm" type="password" autoComplete="new-password" required minLength={MIN_SIGNUP_PASSWORD} value={confirm} onChange={(event) => setConfirm(event.target.value)} disabled={saving} /></div>
        {error && <p className="login-error" role="alert">{error}</p>}
        <button type="submit" className="login-submit" disabled={saving}>{saving ? "Creating account…" : "Create Account"}</button>
      </form>}
      <div className="login-account-links">
        <p>Already have an account? <Link to="/login" state={location.state}>Sign in</Link></p>
        <p>Are you a photographer? <Link to="/signup/photographer">Create a photographer account</Link></p>
      </div>
    </section>
  </main>;
}
