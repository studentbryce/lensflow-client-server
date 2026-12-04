import { createHash, randomBytes } from 'node:crypto';

export class SubscriptionError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
const fail = (status, code, message) => { throw new SubscriptionError(status, code, message); };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const plans = ['starter','professional','studio'];
const sources = ['complimentary','grandfathered','uat','synthetic'];
const invalid = () => fail(400, 'INVALID_REQUEST', 'Check the subscription request fields.');
const uuid = value => { if (typeof value !== 'string' || !UUID.test(value)) invalid(); return value; };
function fields(body, allowed) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => !allowed.includes(k))) invalid();
  return body;
}
function text(value,max) { if (typeof value !== 'string' || !value.trim() || value.trim().length>max) invalid(); return value.trim(); }
function integer(value,min,max) { if (!Number.isSafeInteger(value) || value<min || value>max) invalid(); return value; }
function duration(value) { return value == null ? null : integer(value,1,3650); }
function grant(body) {
  if (!plans.includes(body.plan_code) || !sources.includes(body.assignment_source)) invalid();
  return { plan_code:body.plan_code, assignment_source:body.assignment_source, grant_duration_days:duration(body.grant_duration_days) };
}
export function digestInvitation(code) {
  if (typeof code !== 'string' || !/^[0-9a-f]{64}$/.test(code.trim().toLowerCase())) invalid();
  return createHash('sha256').update(code.trim().toLowerCase()).digest('hex');
}
const errors = {
  APPLICATION_SESSION_REQUIRED:[403,'Sign in again with your password.'],
  PHOTOGRAPHER_REQUIRED:[403,'A photographer account is required.'],
  ADMINISTRATOR_REQUIRED:[403,'Platform administrator access is required.'],
  ADMIN_MFA_REQUIRED:[403,'Complete multi-factor authentication before changing subscriptions.'],
  INVALID_REQUEST:[400,'Check the subscription request fields.'],
  INVALID_PLAN:[422,'The selected plan is not available.'],
  OPERATION_ALREADY_APPLIED:[409,'This operation was already applied. Refresh before retrying.'],
  PAID_ASSIGNMENT_CONFLICT:[409,'The existing paid subscription must be reconciled first.'],
  INVITATION_NOT_ACTIVE:[409,'The invitation is no longer active.'],
};
export function subscriptionQuotaError(error) {
  const dbError = error?.cause ?? error;
  if (dbError?.code !== 'P0001' || dbError?.message !== 'SUBSCRIPTION_QUOTA_EXCEEDED') return null;
  const key = ['active_clients','active_services','active_galleries','portfolio_items','monthly_bookings'].includes(dbError.details) ? dbError.details : null;
  return { code:'SUBSCRIPTION_QUOTA_EXCEEDED', message:'The subscription resource limit has been reached.', ...(key ? { resource:key } : {}) };
}
async function rpc(db,name,args) {
  const { data,error } = await db.rpc(name,args);
  if (!error) return data;
  if (Object.hasOwn(errors,error.message)) {
    const [status,message] = errors[error.message]; fail(status,error.message,message);
  }
  if (['22P02','22007','22008','22003'].includes(error.code)) invalid();
  if (error.code === '23505') fail(409,'OPERATION_CONFLICT','The operation conflicts with an existing record. Refresh before retrying.');
  const failure = new Error('Subscription operation failed.'); failure.cause = error; throw failure;
}
export const getEntitlements = db => rpc(db,'my_subscription_entitlements');
export const getUsage = db => rpc(db,'my_subscription_usage');
export async function redeemInvitation(db,body) {
  fields(body,['code']);
  const outcome = await rpc(db,'redeem_subscription_invitation',{p_code_digest:'\\x'+digestInvitation(body.code)});
  if (outcome === 'redeemed' || outcome === 'already_redeemed') return { outcome };
  if (outcome === 'photographer_required' || outcome === 'account_verification_required') fail(403,'INVITATION_ACCOUNT_REQUIRED','A verified photographer account is required.');
  if (outcome === 'assignment_conflict') fail(409,'ASSIGNMENT_CONFLICT','An existing subscription must be managed by an administrator.');
  if (outcome === 'invalid_invitation') fail(422,'INVALID_INVITATION','This invitation is unavailable or invalid.');
  throw new Error('Unexpected invitation response.');
}
const admin = (db,action,args={}) => rpc(db,'subscription_admin_operation',{p_action:action,p_args:args});
export const getAdminIdentity = db => admin(db,'identity');
export const getPlans = db => admin(db,'plans');
export const getPhotographerUsage = (db,id) => admin(db,'photographer_usage',{photographer_id:uuid(id)});
export function listAdmin(db,action,query) {
  if (!['photographers','invitations','activity'].includes(action)) invalid();
  fields(query,['limit','offset']);
  const parse = (value,fallback,min,max) => value===undefined ? fallback : (typeof value==='string' && /^\d+$/.test(value) ? integer(Number(value),min,max) : invalid());
  return admin(db,action,{limit:parse(query.limit,50,1,100),offset:parse(query.offset,0,0,100000)});
}
export function changeAssignment(db,id,body,revoke=false) {
  fields(body,revoke?['operation_key','reason']:['operation_key','reason','plan_code','assignment_source','grant_duration_days']);
  return admin(db,revoke?'revoke_assignment':'assign',{photographer_id:uuid(id),operation_key:uuid(body.operation_key),reason:text(body.reason,500),...(revoke?{}:grant(body))});
}
export async function createInvitation(db,body) {
  fields(body,['operation_key','reason','label','plan_code','assignment_source','grant_duration_days','max_redemptions','redeem_before','recipient_email']);
  const deadline = body.redeem_before;
  if (typeof deadline!=='string' || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(deadline) || !Number.isFinite(Date.parse(deadline))) invalid();
  const email = body.recipient_email == null ? null : text(body.recipient_email,254).toLowerCase();
  if (email && !/^[^\s@]+@[^\s@]+$/.test(email)) invalid();
  const args={...grant(body),operation_key:uuid(body.operation_key),reason:text(body.reason,500),label:text(body.label,120),max_redemptions:integer(body.max_redemptions??1,1,1000),redeem_before:deadline,recipient_email:email};
  const code = randomBytes(32).toString('hex');
  const result = await admin(db,'create_invite',{...args,code_digest_hex:digestInvitation(code)});
  return {...result,code};
}
export function revokeInvitation(db,id,body) {
  fields(body,['operation_key','reason']);
  return admin(db,'revoke_invite',{invite_id:uuid(id),operation_key:uuid(body.operation_key),reason:text(body.reason,500)});
}
