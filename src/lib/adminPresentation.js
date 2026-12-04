export function administratorAccess(identity,userId) {
  if(!identity||identity.administrator!==true||identity.user_id!==userId)return 'denied';
  return identity.mfa_verified===true?'ready':'mfa';
}
export function optionalGrantDays(value) {
  if(value==='')return null;
  const number=Number(value);
  if(!Number.isInteger(number)||number<1||number>3650)throw new Error('Grant duration must be 1–3650 days, or blank for indefinite access.');
  return number;
}
export function invitationDeadline(value,now=Date.now()) {
  const time=new Date(value).getTime();
  if(!Number.isFinite(time)||time<=now||time>now+365*86400000)throw new Error('Choose an invitation deadline within the next 365 days.');
  return new Date(time).toISOString();
}
export function invitationStatus(invite,now=Date.now()) {
  if(invite.revoked_at)return 'Revoked';
  if(new Date(invite.redeem_before).getTime()<=now)return 'Expired';
  if(Number(invite.redemptions)>=Number(invite.max_redemptions))return 'Exhausted';
  return 'Available';
}
