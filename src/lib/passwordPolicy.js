// Shared password policy for registration and recovery. Never trim passwords.
export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_BYTES = 72;
export function passwordValidationError(password, confirmation = password) {
  if (typeof password !== 'string' || [...password].length < MIN_PASSWORD_LENGTH) {
    return 'Use a password with at least 12 characters.';
  }
  if (new TextEncoder().encode(password).length > MAX_PASSWORD_BYTES) {
    return 'Choose a shorter password (maximum 72 UTF-8 bytes).';
  }
  if (password !== confirmation) return 'Your passwords do not match.';
  return null;
}
