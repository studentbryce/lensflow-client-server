// Shared registration contract; no role or entitlement is granted by this client.
export const MIN_SIGNUP_PASSWORD = 12;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const CONFIRMATION_MESSAGE = 'If registration is available for this email, check your inbox for a confirmation link. If you already have an account, sign in instead.';
function clean(value,max,label) {
  const text=typeof value==='string'?value.trim():'';
  if(!text || text.length>max || [...text].some(char=>char.charCodeAt(0)<32 || char.charCodeAt(0)===127)) throw new Error(label+' is missing or invalid.');
  return text;
}
export function normalizeRegistrationEmail(value) {
  const email=clean(value,255,'Email address').toLowerCase();
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Enter a valid email address.');
  return email;
}
export function registrationDestination(role,photographerId,serviceId) {
  if(role==='photographer') return '/photographer';
  if(role!=='client'||!UUID.test(photographerId??'')) throw new Error('Please select an available photographer.');
  const query=new URLSearchParams({photographer:photographerId});
  if(typeof serviceId==='string'&&UUID.test(serviceId))query.set('service',serviceId);
  return '/client/bookings/new?'+query;
}
export function buildRegistration(input,origin) {
  const {role,password,confirm,photographerId,serviceId}=input;
  if(!['client','photographer'].includes(role))throw new Error('Invalid registration type.');
  const email=normalizeRegistrationEmail(input.email);
  const metadata={signup_type:role,first_name:clean(input.firstName,100,'First name'),last_name:clean(input.lastName,100,'Last name')};
  if(typeof password!=='string'||[...password].length<MIN_SIGNUP_PASSWORD)throw new Error('Use a password with at least 12 characters.');
  if(new TextEncoder().encode(password).length>72)throw new Error('Choose a shorter password (maximum 72 UTF-8 bytes).');
  if(password!==confirm)throw new Error('Your passwords do not match.');
  if(role==='photographer')metadata.business_name=clean(input.businessName,150,'Business name');
  else {
    if(!UUID.test(photographerId??''))throw new Error('Please select an available photographer.');
    metadata.photographer_id=photographerId;
  }
  const destination=registrationDestination(role,photographerId,serviceId);
  return {destination,credentials:{email,password,options:{data:metadata,emailRedirectTo:new URL(destination,origin).href}}};
}
// Never forward provider text, tokens, stack traces or account-existence errors.
export function registrationErrorMessage(error) {
  switch(error?.code) {
    case 'weak_password': return 'Choose a stronger password and try again.';
    case 'email_address_invalid': return 'Enter a valid email address.';
    case 'over_email_send_rate_limit':
    case 'over_request_rate_limit': return 'Too many requests. Please try again later.';
    case 'signup_disabled': return 'Registration is currently unavailable. Please try again later.';
    case 'captcha_failed': return 'Verification failed. Please try again.';
    default: return 'Unable to complete registration. Please try again or sign in if you already have an account.';
  }
}
export async function registerAccount(auth,input,origin) {
  const {destination,credentials}=buildRegistration(input,origin);
  let result;
  try { result=await auth.signUp(credentials); }
  catch(error) { throw new Error(registrationErrorMessage(error), { cause: error }); }
  if(result.error) {
    if(['user_already_exists','email_exists'].includes(result.error.code))return {destination,confirmationRequired:true,email:credentials.email};
    throw new Error(registrationErrorMessage(result.error));
  }
  return {destination,confirmationRequired:!result.data?.session,email:credentials.email};
}
export async function resendRegistration(auth,email,origin,role,photographerId,serviceId) {
  const destination=registrationDestination(role,photographerId,serviceId);
  const normalized=normalizeRegistrationEmail(email);
  let result;
  try { result=await auth.resend({type:'signup',email:normalized,options:{emailRedirectTo:new URL(destination,origin).href}}); }
  catch(error) { throw new Error(registrationErrorMessage(error), { cause: error }); }
  if(result.error && ['over_email_send_rate_limit','over_request_rate_limit'].includes(result.error.code))throw new Error(registrationErrorMessage(result.error));
  // Keep responses generic even if the address has no pending registration.
  if(result.error && !['user_not_found','email_not_confirmed','user_already_exists','email_exists','email_already_confirmed'].includes(result.error.code))throw new Error(registrationErrorMessage(result.error));
  return CONFIRMATION_MESSAGE;
}
