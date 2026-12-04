import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { supabase } from "../../lib/supabaseClient";
import { registerAccount, resendRegistration, MIN_SIGNUP_PASSWORD, CONFIRMATION_MESSAGE } from "../../lib/registration";
import { normalizeInvitation, savePendingInvitation } from "../../lib/subscriptionPresentation.js";
import "./Login.css";
import brandLogo from "../../assets/images/Lensflow_brand_logo-transparent.png";

export default function PhotographerSignUp() {
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [businessName, setBusinessName] = useState("");
  const [email, setEmail] = useState("");
  const [invitation, setInvitation] = useState("");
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

  async function submit(event) {
    event.preventDefault();
    if (lock.current) return;

    setError("");
    lock.current = true;
    setSaving(true);
    try {
      const code = normalizeInvitation(invitation);
      const input = {role: "photographer", firstName, lastName, email, password, confirm, businessName};
      const result = await registerAccount(supabase.auth, input, window.location.origin);
      // Account creation has succeeded; a blocked browser store must not turn it into a signup failure.
      try { savePendingInvitation(window.sessionStorage, result.email, code); } catch { /* re-enter after sign-in */ }
      setInvitation("");
      if (!result.confirmationRequired) {
        window.location.assign(code ? "/photographer/subscription" : result.destination);
        return;
      }
      setConfirmationEmail(result.email);
      setConfirmationTarget({});
      setResendAfter(Date.now()+60000);
      setMessage(CONFIRMATION_MESSAGE + (code ? " After signing in, open Subscription to redeem your invitation. Keep your code in case you need to enter it again." : ""));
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
      const response = await resendRegistration(supabase.auth, confirmationEmail, window.location.origin, "photographer", confirmationTarget.photographerId, confirmationTarget.serviceId);
      setResendMessage(response);
    } catch (err) {
      setResendMessage(err.message);
    } finally {
      setResendAfter(Date.now()+60000);
      lock.current = false;
      setSaving(false);
    }
  }

  return (
    <main className="login-page">
      <Link to="/" className="login-logo" aria-label="Back to LensFlow home">
        <img className="login-logo-img" src={brandLogo} alt="LensFlow" />
      </Link>

      <section className="login-card login-card-wide">
        <div className="login-heading">
          <p className="login-eyebrow">For photographers</p>
          <h1>Create your LensFlow account</h1>
          <p>
            Set up your photography business workspace and start managing
            clients, bookings, invoices and galleries.
          </p>
        </div>

        {message ? (
          <div className="login-success"><p role="status">{message}</p><p>Check your spam folder if the message does not arrive.</p><button type="button" className="login-back" onClick={resend} disabled={saving}>{saving ? "Sending…" : "Resend confirmation email"}</button>{resendMessage && <p role="status">{resendMessage}</p>}</div>
        ) : (
          <form className="login-form" onSubmit={submit}>
            <div className="login-form-grid">
              <div className="login-field">
                <label htmlFor="photographer-first">First name</label>
                <input
                  id="photographer-first"
                  autoComplete="given-name"
                  required
                  maxLength={100}
                  value={firstName}
                  onChange={(event) => setFirstName(event.target.value)}
                  disabled={saving}
                />
              </div>

              <div className="login-field">
                <label htmlFor="photographer-last">Last name</label>
                <input
                  id="photographer-last"
                  autoComplete="family-name"
                  required
                  maxLength={100}
                  value={lastName}
                  onChange={(event) => setLastName(event.target.value)}
                  disabled={saving}
                />
              </div>
            </div>

            <div className="login-field">
              <label htmlFor="photographer-business">Business name</label>
              <input
                id="photographer-business"
                autoComplete="organization"
                required
                maxLength={150}
                placeholder="e.g. North Shore Photography"
                value={businessName}
                onChange={(event) => setBusinessName(event.target.value)}
                disabled={saving}
              />
            </div>

            <div className="login-field">
              <label htmlFor="photographer-email">Email</label>
              <input
                id="photographer-email"
                type="email"
                autoComplete="email"
                required
                maxLength={255}
                placeholder="you@example.com"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                disabled={saving}
              />
            </div>

            <div className="login-field">
              <label htmlFor="photographer-password">
                Password (at least 12 characters)
              </label>
              <input
                id="photographer-password"
                type="password"
                autoComplete="new-password"
                required
                minLength={MIN_SIGNUP_PASSWORD}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                disabled={saving}
              />
            </div>

            <div className="login-field">
              <label htmlFor="photographer-confirm">Confirm password</label>
              <input
                id="photographer-confirm"
                type="password"
                autoComplete="new-password"
                required
                minLength={MIN_SIGNUP_PASSWORD}
                value={confirm}
                onChange={(event) => setConfirm(event.target.value)}
                disabled={saving}
              />
            </div>

            <div className="login-field">
              <label htmlFor="photographer-invitation">Subscription invitation code (optional)</label>
              <input id="photographer-invitation" aria-describedby="photographer-invitation-help" type="password" autoComplete="off" spellCheck={false} maxLength={64} value={invitation} onChange={event => setInvitation(event.target.value)} disabled={saving} />
              <small className="login-field-note" id="photographer-invitation-help">Without an invitation, your account starts on Free. A code is redeemed after email confirmation and password sign-in. Keep it for your records; this tab can temporarily remember it.</small>
            </div>

            {error && (
              <div className="login-error" role="alert">
                {error}
              </div>
            )}

            <button type="submit" className="login-submit" disabled={saving}>
              {saving ? "Creating account…" : "Create Photographer Account"}
              {!saving && <span>→</span>}
            </button>
          </form>
        )}

        <div className="login-account-links">
          <p>
            Already have an account? <Link to="/login">Sign in</Link>
          </p>
          <p>
            Booking a photographer? <Link to="/signup">Create a client account</Link>
          </p>
        </div>
      </section>

      <p className="login-footer">
        LensFlow · Photography Business Management
      </p>
    </main>
  );
}
