/** Account provisioning is performed atomically by the authenticated database RPC. */
export class OnboardingError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
function failure(label, cause) {
  const error = new Error(`Unable to ${label}.`);
  error.cause = cause;
  return error;
}
export async function getAccountProfile(db, user) {
  if (!user?.id) throw new OnboardingError(401, 'UNAUTHORIZED', 'Please sign in.');
  const { data, error } = await db.from('profiles').select('*').eq('user_id', user.id).maybeSingle();
  if (error) throw failure('load account profile', error);
  return data;
}
export async function completeAccount(db, user) {
  if (!user?.id || !user.email) throw new OnboardingError(401, 'UNAUTHORIZED', 'Please sign in.');
  // No browser input or mutable user_metadata is passed to this function.
  // The database derives identity from auth.uid() and validates the original intent.
  const { data, error } = await db.rpc('complete_account_signup');
  if (error) {
    if (error.code === 'P0001') {
      const errors = {
        ACCOUNT_VERIFICATION_REQUIRED: [403, 'Verify your email before completing account setup.'],
        ACCOUNT_SETUP_REQUIRED: [409, 'Your account setup requires completion. Please contact support.'],
        PHOTOGRAPHER_UNAVAILABLE: [422, 'The selected photographer is no longer available for online signup.'],
      };
      if (Object.hasOwn(errors, error.message)) {
        const [status, message] = errors[error.message];
        throw new OnboardingError(status, error.message, message);
      }
    }
    throw failure('complete account setup', error);
  }
  if (!data || data.user_id !== user.id || !['client', 'photographer'].includes(data.role)) {
    throw failure('verify account setup result');
  }
  return data;
}
