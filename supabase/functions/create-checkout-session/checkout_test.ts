import { toMinorUnits,isUuid,accountId,sessionId,trustedCheckoutUrl,paymentMatches,canRetryUnresolved,validateSession,openSession,checkoutUnavailableReason } from "./checkout.ts";
import type { Invoice,Payment } from "./checkout.ts";

const now=Date.parse("2026-12-03T00:00:00Z"),id="cs_test_fixture",account="acct_fixture";
const invoice:Invoice={invoice_id:"11111111-1111-4111-8111-111111111111",client_id:"22222222-2222-4222-8222-222222222222",photographer_id:"33333333-3333-4333-8333-333333333333",invoice_number:"INV-1",total_amount:"49.95",status:"sent"};
const payment:Payment={payment_id:"44444444-4444-4444-8444-444444444444",invoice_id:invoice.invoice_id,client_id:invoice.client_id,amount:"49.95",currency:"NZD",status:"pending",stripe_account_id:account,stripe_checkout_session_id:id,created_at:new Date(now).toISOString()};
const url="https://checkout.stripe.com/c/pay/"+id+"#fixture";
const raw={id,object:"checkout.session",livemode:false,mode:"payment",currency:"nzd",amount_total:4995,client_reference_id:invoice.invoice_id,metadata:{payment_id:payment.payment_id,invoice_id:invoice.invoice_id,client_id:invoice.client_id,photographer_id:invoice.photographer_id},status:"open",payment_status:"unpaid",url,expires_at:now/1000+600};
function eq(a:unknown,b:unknown){if(a!==b)throw new Error("Unexpected result "+JSON.stringify([a,b]));}

for(const [value,cents] of [["500.00",50000],["49.95",4995],[0.1,10],["49.9500",4995],["999999.99",99999999]] as const)Deno.test("money "+value,()=>eq(toMinorUnits(value),cents));
for(const [n,v] of [["zero",0],["negative",-1],["precision","49.951"],["overflow","1000000"],["NaN",NaN],["Infinity",Infinity],["null",null],["object",{}],["array",[1]],["exponent","1e2"],["empty",""],["huge","9".repeat(100)]] as const)Deno.test("invalid money "+n,()=>{let failed=false;try{toMinorUnits(v);}catch{failed=true;}eq(failed,true);});
Deno.test("identifier formats",()=>{eq(isUuid(invoice.invoice_id),true);eq(isUuid("wrong"),false);eq(accountId(account),true);eq(accountId("acct_/"),false);eq(sessionId(id),true);eq(sessionId("cs_live_fixture"),false);});
Deno.test("trusted URL preserves fragment",()=>eq(trustedCheckoutUrl(url,id),true));
for(const u of ["http://checkout.stripe.com/c/pay/"+id,"https://checkout.stripe.com.evil.test/c/pay/"+id,"https://user@checkout.stripe.com/c/pay/"+id,"https://checkout.stripe.com:8443/c/pay/"+id,"https://checkout.stripe.com/c/pay/cs_test_other","https://checkout.stripe.com/","https://checkout.stripe.com/c/pay/"+id+"\n"])Deno.test("invalid checkout URL "+JSON.stringify(u),()=>eq(trustedCheckoutUrl(u,id),false));
Deno.test("matching payment",()=>eq(paymentMatches(payment,invoice,account,4995),true));
for(const [n,change] of [["amount",{amount:1}],["client",{client_id:"other"}],["invoice",{invoice_id:"other"}],["currency",{currency:"USD"}],["account",{stripe_account_id:"acct_other"}],["missing account",{stripe_account_id:null}],["status",{status:"successful"}],["session",{stripe_checkout_session_id:"cs_live_fixture"}]] as const)Deno.test("payment mismatch "+n,()=>eq(paymentMatches({...payment,...change},invoice,account,4995),false));
for(const [n,age,ok] of [["fresh",0,true],["just inside",23*3600000-1,true],["deadline",23*3600000,false],["old",24*3600000,false],["future",-1000,false]] as const)Deno.test("retry "+n,()=>eq(canRetryUnresolved(new Date(now-age).toISOString(),now),ok));
Deno.test("invalid retry date",()=>eq(canRetryUnresolved("invalid",now),false));
Deno.test("valid open session",()=>{const s=validateSession(raw,payment,invoice,4995);if(!s)throw Error("Invalid fixture");eq(openSession(s,now),true);});
for(const [n,change] of [["id",{id:"cs_test_other"}],["live",{livemode:true}],["missing mode flag",{livemode:undefined}],["object",{object:"payment_intent"}],["mode",{mode:"subscription"}],["currency",{currency:"usd"}],["amount",{amount_total:4996}],["amount type",{amount_total:"4995"}],["reference",{client_reference_id:"other"}],["metadata",{metadata:{...raw.metadata,client_id:"other"}}],["missing metadata",{metadata:null}],["status",{status:"unknown"}],["expiry",{expires_at:null}]] as const)Deno.test("session mismatch "+n,()=>eq(validateSession({...raw,...change},payment,invoice,4995),null));
for(const [n,change] of [["expired",{status:"expired"}],["paid",{payment_status:"paid"}],["past expiry",{expires_at:now/1000}],["unsafe url",{url:"https://evil.test"}],["complete",{status:"complete"}]] as const)Deno.test("not reusable "+n,()=>{const s=validateSession({...raw,...change},payment,invoice,4995);if(!s)throw Error("Invalid fixture");eq(openSession(s,now),false);});

Deno.test("trusted Stripe alternative Checkout route",()=>eq(trustedCheckoutUrl("https://checkout.stripe.com/pay/"+id+"#fixture",id),true));
Deno.test("trusted Stripe opaque Checkout route",()=>eq(trustedCheckoutUrl("https://checkout.stripe.com/checkout/opaque-token#fixture",id),true));
Deno.test("alternative route rejects mismatched session",()=>eq(trustedCheckoutUrl("https://checkout.stripe.com/pay/cs_test_other",id),false));
Deno.test("alternative route rejects live session",()=>eq(trustedCheckoutUrl("https://checkout.stripe.com/pay/cs_live_other",id),false));
Deno.test("opaque route rejects foreign host",()=>eq(trustedCheckoutUrl("https://evil.test/checkout/opaque-token",id),false));
Deno.test("diagnostic reports fixed reason without URL",()=>{
  const s=validateSession({...raw,url:"https://evil.test/private"},payment,invoice,4995);
  if(!s)throw Error("Invalid fixture");
  eq(checkoutUnavailableReason(s,now),"checkout_session_url_rejected");
  eq(checkoutUnavailableReason({...s,status:"complete"},now),"checkout_session_not_open");
  eq(checkoutUnavailableReason({...s,payment_status:"paid"},now),"checkout_session_not_unpaid");
  eq(checkoutUnavailableReason({...s,expires_at:now/1000},now),"checkout_session_past_expiry");
  eq(checkoutUnavailableReason({...s,url},now),"checkout_session_reusable");
});
