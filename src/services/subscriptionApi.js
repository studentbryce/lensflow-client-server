import { apiFetch } from './apiClient';
const root='/api/photographer/subscription';
export const getSubscription = options => apiFetch(root,options);
export const getSubscriptionUsage = options => apiFetch(root+'/usage',options);
export const redeemSubscriptionInvitation = (code,options={}) => apiFetch(root+'/redeem',{...options,method:'POST',body:JSON.stringify({code})});
