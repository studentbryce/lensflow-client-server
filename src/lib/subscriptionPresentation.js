// Optional signup invitation is a short-lived, tab-local draft, not an entitlement.
// Never place it in Auth metadata, a URL, localStorage or application logs.
const KEY='lensflow.signup-invitation.v2';
const TTL=24*60*60*1000;
export function normalizeInvitation(value) {
  const code=typeof value==='string'?value.trim().toLowerCase():'';
  if(code&&!/^[0-9a-f]{64}$/.test(code)) throw new Error('Enter the complete 64-character invitation code.');
  return code;
}
export function clearPendingInvitation(storage) { try { storage.removeItem(KEY); } catch { /* storage may be disabled */ } }
export function savePendingInvitation(storage,email,value,now=Date.now()) {
  const code=normalizeInvitation(value);
  if(!code){clearPendingInvitation(storage);return true;}
  try { storage.setItem(KEY,JSON.stringify({email:email.trim().toLowerCase(),code,expiresAt:now+TTL}));return true; }
  catch { return false; }
}
export function readPendingInvitation(storage,email,now=Date.now()) {
  try {
    const raw=storage.getItem(KEY);
    if(!raw)return '';
    const value=JSON.parse(raw);
    if(!Number.isFinite(value.expiresAt)||value.expiresAt<=now||!value.email||!value.code){clearPendingInvitation(storage);return '';}
    if(value.email!==email?.trim().toLowerCase())return '';
    return normalizeInvitation(value.code);
  } catch { clearPendingInvitation(storage);return ''; }
}
export function formatResourceValue(key,value) {
  if(value==null)return 'Unknown';
  if(key==='storage_bytes'){
    const bytes=Number(value);
    if(!Number.isSafeInteger(bytes)||bytes<0)return 'Unknown';
    if(bytes>=1e12)return Number((bytes/1e12).toFixed(2))+' TB';
    if(bytes>=1e9)return Number((bytes/1e9).toFixed(3))+' GB';
    if(bytes>=1e6)return Number((bytes/1e6).toFixed(2))+' MB';
    if(bytes>=1e3)return Number((bytes/1e3).toFixed(2))+' KB';
    return bytes+' B';
  }
  return Number(value).toLocaleString('en-NZ');
}
export const resourceLabels={active_clients:'Clients',active_services:'Active services',active_galleries:'Galleries',monthly_bookings:'Monthly bookings',portfolio_items:'Portfolio items',storage_bytes:'Storage'};
export function quotaMessage(resource) {
  const label=resourceLabels[resource];
  return label?label+' limit reached. No additional capacity is available on this subscription.':'Subscription limit reached. Review your available allowance.';
}
