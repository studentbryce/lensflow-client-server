import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../../context/authStore";
import { MIN_PASSWORD_LENGTH, passwordValidationError } from "../../lib/passwordPolicy.js";
import { sessionId } from "../../context/recoverySession.js";
import "./ResetPassword.css";
import brandLogo from "../../assets/images/Lensflow_brand_logo-transparent.png";

export default function ResetPassword() {
  const { session, status, loading } = useAuth();
  // Remount the form when the identity or session changes.
  return <RecoveryForm key={session?.user?.id + ':' + sessionId(session)} status={status} loading={loading} />;
}

function RecoveryForm({ status, loading }) {
  const navigate = useNavigate();
  const { updatePassword, signOutRecovery } = useAuth();
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [updated, setUpdated] = useState(false);
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const recovery = status === 'recovery';

  async function finish() {
    try {
      const result = await signOutRecovery();
      if (result?.error) throw result.error;
      navigate("/login", { replace: true, state: { passwordReset: true } });
    } catch {
      setError("Your password was updated, but we could not end the recovery session. Please retry signing out.");
    }
  }

  async function handleSubmit(event) {
    event.preventDefault();
    if (busy.current || !recovery) return;
    const validationError = updated ? null : passwordValidationError(password, confirmPassword);
    if (validationError) { setError(validationError); return; }
    busy.current = true;
    setSaving(true);
    setError("");
    try {
      if (!updated) {
        const result = await updatePassword(password);
        if (result?.error) throw result.error;
        setUpdated(true);
        setPassword("");
        setConfirmPassword("");
      }
      await finish();
    } catch {
      setError("Unable to update your password. Please try again or request a new reset link.");
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  return (
    <main className="reset-password-page">
      <button type="button" className="reset-password-logo" onClick={() => navigate("/")} aria-label="Go to LensFlow home" disabled={saving}>
        <img className="reset-password-logo-img" src={brandLogo} alt="LensFlow" />
      </button>
      <section className="reset-password-card">
        <div className="reset-password-heading">
          <p className="reset-password-eyebrow">Account recovery</p>
          <h1>Create a new password</h1>
          <p>Use at least {MIN_PASSWORD_LENGTH} characters and avoid reusing a password from another service.</p>
        </div>
        {loading ? (
          <div className="reset-password-state" role="status">
            <div className="reset-password-spinner" />
            <strong>Checking reset link...</strong>
          </div>
        ) : !recovery ? (
          <>
            <div className="reset-password-message reset-password-error" role="alert">
              A valid password recovery session is required. Please request a new reset link.
            </div>
            <button type="button" className="reset-password-submit" onClick={() => navigate("/forgot-password")}>Request New Reset Link</button>
          </>
        ) : (
          <form className="reset-password-form" onSubmit={handleSubmit}>
            {!updated && <>
              <div className="reset-password-field">
                <label htmlFor="new-password">New Password</label>
                <input id="new-password" name="new-password" type="password" value={password}
                  onChange={event => {setPassword(event.target.value);setError("");}}
                  autoComplete="new-password" required minLength={MIN_PASSWORD_LENGTH} disabled={saving} />
                <small>Minimum {MIN_PASSWORD_LENGTH} characters, maximum 72 UTF-8 bytes.</small>
              </div>
              <div className="reset-password-field">
                <label htmlFor="confirm-password">Confirm New Password</label>
                <input id="confirm-password" name="confirm-password" type="password" value={confirmPassword}
                  onChange={event => {setConfirmPassword(event.target.value);setError("");}}
                  autoComplete="new-password" required minLength={MIN_PASSWORD_LENGTH} disabled={saving} />
              </div>
            </>}
            {updated && <div className="reset-password-message reset-password-success" role="status">Password updated. End your recovery session to sign in again.</div>}
            {error && <div className="reset-password-message reset-password-error" role="alert">{error}</div>}
            <button type="submit" className="reset-password-submit" disabled={saving}>
              {saving ? "Please wait..." : updated ? "Retry Sign Out" : "Update Password"}
            </button>
          </form>
        )}
        {!recovery && <button type="button" className="reset-password-back" onClick={() => navigate("/login")} disabled={saving}>← Back to Sign In</button>}
      </section>
      <p className="reset-password-footer">LensFlow · Photography Business Management</p>
    </main>
  );
}
