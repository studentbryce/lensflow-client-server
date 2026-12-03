import { loadWebhookConfig, requireSupabaseTarget } from "../_shared/config.ts";
import type { EnvReader } from "../_shared/config.ts";
import { assertSandboxEvent } from "../_shared/stripeMode.ts";
import { jsonResponse } from "../_shared/cors.ts";
import { accountId, sessionId } from "../create-checkout-session/checkout.ts";
import type { Invoice } from "../create-checkout-session/checkout.ts";
import { record, stripeId, reconcileSession, verifyIntent, assertSettlement } from "./reconciliation.ts";
import type { StoredPayment, Evidence } from "./reconciliation.ts";

export interface Store {
  payment(session:string):Promise<StoredPayment|null>;
  invoice(id:string):Promise<Invoice|null>;
  settle(p:StoredPayment,e:Evidence,paidAt:string):Promise<boolean>;
  markInvoice(i:Invoice):Promise<boolean>;
  expire(p:StoredPayment):Promise<boolean>;
}
export interface Dependencies {
  env:EnvReader;
  verify(body:string,signature:string,secret:string,key:string,now:number):Promise<unknown>;
  store(url:string,key:string):Store;
  fetch:typeof fetch;
  log(code:string):void;
  now():number;
}
const MAX_BODY=1024*1024;
async function rawBody(req:Request):Promise<string>{
  const reader=req.body?.getReader();
  if(!reader)throw new Error("Missing body.");
  const chunks:Uint8Array[]=[];let size=0;
  try{
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>MAX_BODY){await reader.cancel();throw new Error("Body too large.");}
      chunks.push(value);
    }
  }finally{reader.releaseLock();}
  const bytes=new Uint8Array(size);let offset=0;
  for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  return new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes);
}
export function createHandler(d:Dependencies){
  return async(req:Request):Promise<Response>=>{
    const reply=(body:unknown,status:number)=>jsonResponse(body,status);
    if(req.method!=="POST")return jsonResponse({error:"Method not allowed."},405,{Allow:"POST"});
    let url:string,key:string,secret:string,expected:string,stripeKey:string;
    try{
      const config=loadWebhookConfig(d.env);
      stripeKey=config.stripeSecretKey;secret=config.webhookSigningSecret;
      url=requireSupabaseTarget(d.env);
      key=d.env("SUPABASE_SERVICE_ROLE_KEY")??"";
      expected=d.env("EXPECTED_STRIPE_ACCOUNT_ID")??"";
      if(!key||key.trim()!==key||key===d.env("SUPABASE_ANON_KEY")||!accountId(expected))throw new Error("Invalid configuration.");
    }catch{d.log("webhook_configuration_error");return reply({error:"Server configuration error."},500);}
    const signature=req.headers.get("stripe-signature");
    if(!signature||signature.length>8192)return reply({error:"Missing or invalid Stripe signature."},400);
    let event:Record<string,unknown>;
    try{
      event=record(await d.verify(await rawBody(req),signature,secret,stripeKey,d.now()));
      assertSandboxEvent(event);
      if(typeof event.id!=="string"||!/^evt_[A-Za-z0-9]+$/.test(event.id)||event.object!=="event"||
        typeof event.type!=="string"||typeof event.created!=="number"||!Number.isSafeInteger(event.created)||
        event.created<=0||event.created*1000>d.now()+300000)throw new Error("Invalid event.");
    }catch{d.log("webhook_event_rejected");return reply({error:"Invalid Stripe event."},400);}
    const ack=()=>reply({received:true,event_id:event.id},200);
    if(event.type!=="checkout.session.completed"&&event.type!=="checkout.session.expired")return ack();
    try{
      const account=event.account;
      if(!accountId(account)||account===expected)throw new Error("Invalid connected account.");
      const raw=record(record(event.data).object);
      if(!sessionId(raw.id))throw new Error("Invalid session.");
      const stripe=async(path:string,connected=false)=>{
        const headers:Record<string,string>={Authorization:"Bearer "+stripeKey,"Stripe-Version":"2026-07-29.dahlia"};
        if(connected)headers["Stripe-Account"]=account;
        const response=await d.fetch("https://api.stripe.com"+path,{method:"GET",headers,redirect:"error",signal:AbortSignal.timeout(15000)});
        if(!response.ok)throw new Error("Stripe request failed.");
        return record(await response.json());
      };
      if((await stripe("/v1/account")).id!==expected)throw new Error("Stripe environment mismatch.");
      const store=d.store(url,key);
      let p=await store.payment(raw.id);
      if(!p)throw new Error("Payment unavailable.");
      let i=await store.invoice(p.invoice_id);
      if(!i)throw new Error("Invoice unavailable.");
      const {session,cents}=reconcileSession(raw,p,i,account);
      if(event.type==="checkout.session.expired"){
        if(session.status!=="expired"||session.payment_status!=="unpaid")throw new Error("Invalid expiry.");
        // Verify the current Stripe state before retiring an attempt.
        const current=await stripe("/v1/checkout/sessions/"+encodeURIComponent(session.id),true);
        const verified=reconcileSession(current,p,i,account).session;
        if(verified.status!=="expired"||verified.payment_status!=="unpaid")throw new Error("Expiry not confirmed.");
        if(p.status==="pending"){
          if(p.paid_at!==null||p.stripe_payment_intent_id!==null||p.stripe_charge_id!==null)throw new Error("Payment evidence exists.");
          if(!await store.expire(p))throw new Error("Expiry conflict.");
        }else if(!["successful","failed","refunded"].includes(p.status))throw new Error("Unknown payment status.");
        return ack();
      }
      if(session.status!=="complete"||session.payment_status!=="paid")throw new Error("Payment not confirmed.");
      const intent=stripeId(raw.payment_intent,"pi_");
      const pi=await stripe("/v1/payment_intents/"+encodeURIComponent(intent),true);
      const evidence=verifyIntent(pi,intent,cents,p,i);
      assertSettlement(p,i,evidence);
      const fresh=await store.invoice(i.invoice_id);
      if(!fresh)throw new Error("Invoice unavailable.");
      reconcileSession(raw,p,fresh,account);
      assertSettlement(p,fresh,evidence);
      i=fresh;
      if(p.status==="pending"){
        if(!await store.settle(p,evidence,new Date((event.created as number)*1000).toISOString()))throw new Error("Payment conflict.");
      }
      // Re-read before invoice reconciliation. A prior delivery may have updated
      // the payment but failed to update the invoice. Never overwrite a refund.
      const latest=await store.payment(session.id);
      const invoice=await store.invoice(i.invoice_id);
      if(!latest||!invoice||latest.payment_id!==p.payment_id||latest.status!=="successful")throw new Error("Settlement unavailable.");
      p=latest;i=invoice;
      reconcileSession(raw,p,i,account);
      assertSettlement(p,i,evidence);
      if(i.status!=="paid"&&!await store.markInvoice(i))throw new Error("Invoice conflict.");
      return ack();
    }catch{
      d.log("webhook_reconciliation_failed");
      return reply({error:"Webhook processing failed."},500);
    }
  };
}
