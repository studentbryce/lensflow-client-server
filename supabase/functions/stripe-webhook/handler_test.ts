import { createHandler } from "./handler.ts";
import type { Dependencies,Store } from "./handler.ts";
import type { StoredPayment } from "./reconciliation.ts";
import type { Invoice } from "../create-checkout-session/checkout.ts";

const now=Date.parse("2026-12-03T00:00:00Z"), timestamp=now/1000;
const platform="acct_fixturePlatform",account="acct_fixtureMerchant",sid="cs_test_fixture",intent="pi_fixture",charge="ch_fixture";
const invoice:Invoice={invoice_id:"11111111-1111-4111-8111-111111111111",client_id:"22222222-2222-4222-8222-222222222222",photographer_id:"33333333-3333-4333-8333-333333333333",invoice_number:"INV-1",total_amount:"49.95",status:"sent"};
const payment:StoredPayment={payment_id:"44444444-4444-4444-8444-444444444444",invoice_id:invoice.invoice_id,client_id:invoice.client_id,amount:"49.95",currency:"NZD",status:"pending",stripe_account_id:account,stripe_checkout_session_id:sid,created_at:new Date(now-600000).toISOString(),stripe_payment_intent_id:null,stripe_charge_id:null,paid_at:null};
const metadata={payment_id:payment.payment_id,invoice_id:invoice.invoice_id,client_id:invoice.client_id,photographer_id:invoice.photographer_id};
const session={id:sid,object:"checkout.session",livemode:false,mode:"payment",currency:"nzd",amount_total:4995,client_reference_id:invoice.invoice_id,metadata,status:"complete",payment_status:"paid",expires_at:timestamp+600,payment_intent:intent};
const pi={id:intent,object:"payment_intent",livemode:false,status:"succeeded",currency:"nzd",amount:4995,amount_received:4995,metadata,latest_charge:charge};
const event={id:"evt_fixture",object:"event",type:"checkout.session.completed",livemode:false,created:timestamp,account,data:{object:session}};
const expired={...session,status:"expired",payment_status:"unpaid",payment_intent:null};
const expiry={...event,type:"checkout.session.expired",data:{object:expired}};
function eq(a:unknown,b:unknown){if(a!==b)throw Error("Unexpected result "+JSON.stringify([a,b]));}
function fixture(){
  const env:Record<string,string>={STRIPE_MODE:"test",STRIPE_SECRET_KEY:"sk_test_"+"fixture",STRIPE_WEBHOOK_SIGNING_SECRET:"whsec_"+"fixture",EXPECTED_STRIPE_ACCOUNT_ID:platform,EXPECTED_SUPABASE_PROJECT_REF:"dlkgkjhshybzhydfarhg",SUPABASE_URL:"https://dlkgkjhshybzhydfarhg.supabase.co",SUPABASE_SECRET_KEYS: JSON.stringify({ default: "sb_secret_fixture" })};
  const calls:string[]=[],logs:string[]=[];
  let p:StoredPayment|null={...payment},i:Invoice|null={...invoice};
  let current:unknown=expired,piResponse:unknown=pi,platformResponse:unknown={id:platform};
  const store:Store={
    payment:async id=>{eq(id,sid);calls.push("payment");return p;},
    invoice:async id=>{eq(id,invoice.invoice_id);calls.push("invoice");return i;},
    settle:async(prior,e,paidAt)=>{calls.push("settle");eq(prior.payment_id,payment.payment_id);eq(e.intent,intent);eq(e.charge,charge);p={...prior,status:"successful",stripe_payment_intent_id:e.intent,stripe_charge_id:e.charge,paid_at:paidAt};return true;},
    markInvoice:async prior=>{calls.push("markInvoice");i={...prior,status:"paid"};return true;},
    expire:async prior=>{calls.push("expire");p={...prior,status:"failed"};return true;},
  };
  const deps:Dependencies={
    env:n=>env[n],now:()=>now,log:c=>logs.push(c),
    verify:async(body,sig,secret,key,time)=>{calls.push("verify");eq(secret,"whsec_fixture");eq(key,"sk_test_fixture");eq(time,now);if(sig!=="fixture")throw Error("private signature detail");return JSON.parse(body);},
    store:(url,key)=>{calls.push("store");eq(url,env.SUPABASE_URL);eq(key,"sb_secret_fixture");return store;},
    fetch:async(input,opts)=>{
      const u=String(input),h=new Headers(opts?.headers);
      eq(opts?.method,"GET");eq(opts?.redirect,"error");if(!opts?.signal)throw Error("Missing timeout");
      eq(h.get("Authorization"),"Bearer sk_test_fixture");
      if(u.endsWith("/v1/account")){calls.push("platform");eq(h.has("Stripe-Account"),false);return Response.json(platformResponse);}
      eq(h.get("Stripe-Account"),account);
      if(u.endsWith("/v1/payment_intents/"+intent)){calls.push("intent");return Response.json(piResponse);}
      if(u.endsWith("/v1/checkout/sessions/"+sid)){calls.push("session");return Response.json(current);}
      throw Error("Unexpected URL");
    },
  };
  const run=(opts:{method?:string;signature?:string;body?:unknown;raw?:string}={})=>{
    const method=opts.method??"POST",headers=new Headers();
    if(opts.signature!=="")headers.set("stripe-signature",opts.signature??"fixture");
    return createHandler(deps)(new Request("https://example.test",{method,headers,body:method==="POST"?opts.raw??JSON.stringify(opts.body??event):undefined}));
  };
  const writes=()=>calls.filter(c=>["settle","markInvoice","expire"].includes(c));
  return {env,calls,logs,store,deps,run,writes,getPayment:()=>p,getInvoice:()=>i,setPayment:(v:StoredPayment|null)=>{p=v;},setInvoice:(v:Invoice|null)=>{i=v;},setSession:(v:unknown)=>{current=v;},setIntent:(v:unknown)=>{piResponse=v;},setPlatform:(v:unknown)=>{platformResponse=v;}};
}
Deno.test("GET rejected",async()=>{const f=fixture();eq((await f.run({method:"GET"})).status,405);eq(f.calls.length,0);});
Deno.test("OPTIONS rejected",async()=>{const f=fixture();eq((await f.run({method:"OPTIONS"})).status,405);eq(f.calls.length,0);});
for(const n of ["STRIPE_MODE","STRIPE_SECRET_KEY","STRIPE_WEBHOOK_SIGNING_SECRET","EXPECTED_STRIPE_ACCOUNT_ID","EXPECTED_SUPABASE_PROJECT_REF","SUPABASE_SECRET_KEYS"])Deno.test("missing "+n,async()=>{const f=fixture();delete f.env[n];eq((await f.run()).status,500);eq(f.calls.length,0);});
Deno.test("live key rejected",async()=>{const f=fixture();f.env.STRIPE_SECRET_KEY="sk_live_"+"fixture";eq((await f.run()).status,500);eq(f.calls.length,0);});
Deno.test("V1 database rejected",async()=>{const f=fixture();f.env.SUPABASE_URL="https://ewlapshtppspvwbvbcfq.supabase.co";eq((await f.run()).status,500);eq(f.calls.length,0);});
Deno.test("missing signature rejected",async()=>{const f=fixture();eq((await f.run({signature:""})).status,400);eq(f.calls.length,0);});
Deno.test("invalid signature sanitised",async()=>{const f=fixture();const r=await f.run({signature:"forged"});eq(r.status,400);eq((await r.text()).includes("private"),false);eq(f.calls.join(","),"verify");});
Deno.test("oversized body rejected before verification",async()=>{const f=fixture();eq((await f.run({raw:"x".repeat(1024*1024+1)})).status,400);eq(f.calls.length,0);});
Deno.test("malformed JSON rejected",async()=>{const f=fixture();eq((await f.run({raw:"not json"})).status,400);eq(f.calls.join(","),"verify");});
for(const [name,change] of [["live",{livemode:true}],["missing mode",{livemode:undefined}],["invalid ID",{id:"bad"}],["invalid object",{object:"notification"}],["future event",{created:timestamp+301}],["invalid created",{created:0}]] as const)Deno.test("invalid event "+name,async()=>{const f=fixture();eq((await f.run({body:{...event,...change}})).status,400);eq(f.calls.join(","),"verify");});
Deno.test("unhandled signed sandbox event acknowledged",async()=>{const f=fixture();eq((await f.run({body:{...event,type:"account.updated"}})).status,200);eq(f.calls.join(","),"verify");});
for(const account of [undefined,platform,"bad"])Deno.test("invalid connected account "+account,async()=>{const f=fixture();eq((await f.run({body:{...event,account}})).status,500);eq(f.writes().length,0);});
Deno.test("wrong platform prevents database access",async()=>{const f=fixture();f.setPlatform({id:"acct_other"});eq((await f.run()).status,500);eq(f.calls.join(","),"verify,platform");});
Deno.test("missing payment retries",async()=>{const f=fixture();f.setPayment(null);eq((await f.run()).status,500);eq(f.writes().length,0);});
Deno.test("missing invoice retries",async()=>{const f=fixture();f.setInvoice(null);eq((await f.run()).status,500);eq(f.writes().length,0);});
Deno.test("wrong stored account",async()=>{const f=fixture();f.setPayment({...payment,stripe_account_id:"acct_other"});eq((await f.run()).status,500);eq(f.writes().length,0);});
Deno.test("unpaid completed session rejected",async()=>{const f=fixture();eq((await f.run({body:{...event,data:{object:{...session,payment_status:"unpaid"}}}})).status,500);eq(f.writes().length,0);});
Deno.test("mismatched session amount rejected",async()=>{const f=fixture();eq((await f.run({body:{...event,data:{object:{...session,amount_total:1}}}})).status,500);eq(f.writes().length,0);});
Deno.test("invalid PaymentIntent rejected",async()=>{const f=fixture();f.setIntent({...pi,amount_received:1});eq((await f.run()).status,500);eq(f.writes().length,0);});
for(const status of ["draft","cancelled","paid"])Deno.test("pending settlement blocks "+status,async()=>{const f=fixture();f.setInvoice({...invoice,status});eq((await f.run()).status,500);eq(f.writes().length,0);});
Deno.test("completed session settles payment then invoice",async()=>{const f=fixture();const r=await f.run();eq(r.status,200);eq(f.writes().join(","),"settle,markInvoice");eq(f.getPayment()?.paid_at,new Date(now).toISOString());eq(f.getPayment()?.status,"successful");eq(f.getInvoice()?.status,"paid");eq(r.headers.get("Cache-Control"),"no-store");eq((await r.json()).event_id,event.id);});
Deno.test("duplicate completion has no further writes",async()=>{const f=fixture();eq((await f.run()).status,200);eq((await f.run()).status,200);eq(f.writes().join(","),"settle,markInvoice");});
Deno.test("partial database failure recovered on retry",async()=>{const f=fixture();const original=f.store.markInvoice;f.store.markInvoice=async()=>{throw Error("private DB error");};const r=await f.run();eq(r.status,500);eq((await r.text()).includes("private"),false);eq(f.getPayment()?.status,"successful");eq(f.getInvoice()?.status,"sent");f.store.markInvoice=original;eq((await f.run()).status,200);eq(f.writes().join(","),"settle,markInvoice");});
Deno.test("conditional payment conflict retries",async()=>{const f=fixture();f.store.settle=async()=>false;eq((await f.run()).status,500);eq(f.getInvoice()?.status,"sent");});
Deno.test("conditional invoice conflict retries",async()=>{const f=fixture();f.store.markInvoice=async()=>false;eq((await f.run()).status,500);eq(f.getPayment()?.status,"successful");});
Deno.test("successful payment with conflicting evidence rejected",async()=>{const f=fixture();f.setPayment({...payment,status:"successful",paid_at:new Date(now).toISOString(),stripe_payment_intent_id:"pi_other",stripe_charge_id:charge});eq((await f.run()).status,500);eq(f.writes().length,0);});
for(const status of ["failed","refunded"])Deno.test("completion does not restore "+status,async()=>{const f=fixture();f.setPayment({...payment,status});eq((await f.run()).status,500);eq(f.writes().length,0);});
Deno.test("verified expired pending session retired",async()=>{const f=fixture();eq((await f.run({body:expiry})).status,200);eq(f.writes().join(","),"expire");eq(f.getPayment()?.status,"failed");eq(f.getInvoice()?.status,"sent");});
Deno.test("duplicate expiry is idempotent",async()=>{const f=fixture();eq((await f.run({body:expiry})).status,200);eq((await f.run({body:expiry})).status,200);eq(f.writes().join(","),"expire");});
for(const status of ["successful","refunded"])Deno.test("expiry never downgrades "+status,async()=>{const f=fixture();f.setPayment({...payment,status});eq((await f.run({body:expiry})).status,200);eq(f.writes().length,0);});
Deno.test("expiry requires current Stripe state",async()=>{const f=fixture();f.setSession(session);eq((await f.run({body:expiry})).status,500);eq(f.writes().length,0);});
Deno.test("paid expiry rejected",async()=>{const f=fixture();eq((await f.run({body:{...expiry,data:{object:{...expired,payment_status:"paid"}}}})).status,500);eq(f.writes().length,0);});
Deno.test("expiry with existing evidence rejected",async()=>{const f=fixture();f.setPayment({...payment,stripe_payment_intent_id:intent});eq((await f.run({body:expiry})).status,500);eq(f.writes().length,0);});
Deno.test("expiry conditional conflict retries",async()=>{const f=fixture();f.store.expire=async()=>false;eq((await f.run({body:expiry})).status,500);eq(f.getPayment()?.status,"pending");});
Deno.test("Stripe network failure sanitised",async()=>{const f=fixture();f.deps.fetch=async()=>{throw Error("private Stripe error");};const r=await f.run();eq(r.status,500);eq((await r.text()).includes("private"),false);eq(f.writes().length,0);});
Deno.test("invoice changes before payment write",async()=>{const f=fixture();let n=0;f.store.invoice=async()=>++n===1?invoice:{...invoice,status:"cancelled"};eq((await f.run()).status,500);eq(f.writes().length,0);});

Deno.test("publishable key in secret dictionary rejected before signature verification",async()=>{const f=fixture();f.env.SUPABASE_SECRET_KEYS=JSON.stringify({default:"sb_publishable_fixture"});eq((await f.run()).status,500);eq(f.calls.length,0);});
Deno.test("webhook does not require publishable key dictionary",async()=>{const f=fixture();delete f.env.SUPABASE_PUBLISHABLE_KEYS;eq((await f.run()).status,200);eq(f.writes().join(","),"settle,markInvoice");});
