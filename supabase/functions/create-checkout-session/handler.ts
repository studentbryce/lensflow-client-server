import { loadSupabaseKeys } from "../_shared/supabaseKeys.ts";
import { loadBrowserConfig, loadStripeConfig, requireSupabaseTarget, buildAppUrl } from "../_shared/config.ts";
import type { EnvReader } from "../_shared/config.ts";
import { checkBrowserRequest, getCorsHeaders, jsonResponse } from "../_shared/cors.ts";
import { accountId, isUuid, toMinorUnits, paymentMatches, canRetryUnresolved, validateSession, openSession, checkoutUnavailableReason } from "./checkout.ts";
import type { Invoice, Payment } from "./checkout.ts";
export interface User { id: string; email?: string }
export interface Client { client_id:string; user_id:string; photographer_id:string }
export interface Store {
  role(id:string):Promise<string|null>;
  client(id:string):Promise<Client|null>;
  invoice(id:string,client:string):Promise<Invoice|null>;
  successful(id:string):Promise<boolean>;
  connection(id:string):Promise<{stripe_account_id:string;charges_enabled:boolean}|null>;
  business(id:string):Promise<string|null>;
  pending(id:string):Promise<Payment|null>;
  insert(i:Invoice,account:string):Promise<Payment|null>; // null = unique conflict
  expire(p:Payment):Promise<boolean>;
  attach(p:Payment,id:string):Promise<boolean>;
}
export interface Dependencies {
  env:EnvReader; authenticate(url:string,key:string,token:string):Promise<User|null>;
  store(url:string,key:string):Store; fetch:typeof fetch; log(code:string):void; now():number;
}
function required(env:EnvReader,name:string):string {
  const v=env(name); if(!v || v.trim()!==v)throw new Error("Invalid configuration.");return v;
}
class StripeFailure extends Error {
  constructor(readonly status:number){super("Stripe request failed.");}
}
export function createHandler(d:Dependencies){
  return async(req:Request):Promise<Response>=>{
    let headers:Record<string,string>={Vary:"Origin"};
    const reply=(body:unknown,status:number)=>jsonResponse(body,status,headers);
    const conflict=(error="Payment attempt requires reconciliation. Please try again or contact support.")=>reply({error},409);
    try {
      const browser=loadBrowserConfig(d.env),origin=req.headers.get("Origin");
      headers=getCorsHeaders(browser,origin);
      const rejected=checkBrowserRequest(req,browser);if(rejected)return rejected;
      const url=requireSupabaseTarget(d.env),{stripeSecretKey}=loadStripeConfig(d.env);
      const {publishableKey:anon,secretKey:admin}=loadSupabaseKeys(d.env);
      const expected=required(d.env,"EXPECTED_STRIPE_ACCOUNT_ID");
      if(!accountId(expected)||anon===admin)throw new Error("Invalid configuration.");
      const token=/^Bearer ([^\s,]+)$/i.exec(req.headers.get("Authorization")??"")?.[1];
      if(!token)return reply({error:"Authentication required."},401);
      const user=await d.authenticate(url,anon,token);
      if(!user)return reply({error:"Invalid or expired session."},401);
      let input;try{input=await req.json();}catch{return reply({error:"Invalid request body."},400);}
      if(!isUuid(input?.invoice_id))return reply({error:"A valid invoice ID is required."},400);
      const store=d.store(url,admin);
      if(await store.role(user.id)!=="client")return reply({error:"Only client accounts can pay invoices."},403);
      const client=await store.client(user.id);
      if(!client||client.user_id!==user.id)return reply({error:"Only client accounts can pay invoices."},403);
      const invoice=await store.invoice(input.invoice_id,client.client_id);
      if(!invoice||invoice.invoice_id!==input.invoice_id||invoice.client_id!==client.client_id||invoice.photographer_id!==client.photographer_id)
        return reply({error:"Invoice is unavailable."},404);
      if(!["sent","overdue"].includes(invoice.status))return conflict("This invoice is not currently payable.");
      let cents:number;try{cents=toMinorUnits(invoice.total_amount);}catch{return reply({error:"This invoice has an invalid payment total."},400);}
      if(await store.successful(invoice.invoice_id))return conflict("This invoice has already been paid.");
      const connection=await store.connection(invoice.photographer_id);
      if(!connection||connection.charges_enabled!==true)return conflict("Online payment is not available for this photographer.");
      const account=connection.stripe_account_id;
      if(!accountId(account)||account===expected)throw new Error("Invalid connected account.");
      const stripe=async(path:string,method="GET",body?:URLSearchParams,key?:string,connected=false):Promise<unknown>=>{
        const h:Record<string,string>={Authorization:"Bearer "+stripeSecretKey,"Stripe-Version":"2026-07-29.dahlia"};
        if(connected)h["Stripe-Account"]=account;
        if(body)h["Content-Type"]="application/x-www-form-urlencoded";
        if(key)h["Idempotency-Key"]=key;
        try{
          const r=await d.fetch("https://api.stripe.com"+path,{method,headers:h,body:body?.toString(),redirect:"error",signal:AbortSignal.timeout(15000)});
          if(!r.ok)throw new StripeFailure(502);
          return await r.json();
        }catch(e){if(e instanceof StripeFailure)throw e;throw new StripeFailure(e instanceof Error && ["TimeoutError","AbortError"].includes(e.name)?504:502);}
      };
      try{
        const platform=await stripe("/v1/account") as {id?:unknown}|null;
        if(platform?.id!==expected)throw new Error("Wrong platform.");
      }catch{d.log("checkout_platform_check_failed");return reply({error:"Could not verify payment environment."},503);}
      const merchant=await stripe("/v1/accounts/"+encodeURIComponent(account)) as Record<string,unknown>|null;
      if(!merchant||merchant.id!==account||merchant.object!=="account"||("livemode" in merchant&&merchant.livemode!==false))
        throw new StripeFailure(502);
      if(merchant.charges_enabled!==true)return conflict("The photographer's Stripe account is not currently enabled for card payments.");
      // Re-read invoice and successful status around external requests. This is not
      // a substitute for a transactional invoice/payment reservation in V2.
      const stillPayable=async()=>{
        const fresh=await store.invoice(invoice.invoice_id,client.client_id);
        const current=await store.connection(invoice.photographer_id);
        return !!fresh&&fresh.invoice_id===invoice.invoice_id&&fresh.client_id===client.client_id&&fresh.photographer_id===invoice.photographer_id&&
          ["sent","overdue"].includes(fresh.status)&&toMinorUnits(fresh.total_amount)===cents&&
          fresh.invoice_number===invoice.invoice_number&&current?.stripe_account_id===account&&current.charges_enabled===true&&
          !await store.successful(invoice.invoice_id);
      };
      if(!await stillPayable())return conflict("Invoice or payment account has changed.");
      let payment=await store.pending(invoice.invoice_id);
      if(!payment){
        payment=await store.insert(invoice,account);
        if(!payment)payment=await store.pending(invoice.invoice_id);
        if(!payment)return conflict("A payment attempt is already being prepared. Please try again.");
      }
      if(!paymentMatches(payment,invoice,account,cents))return conflict();
      if(payment.stripe_checkout_session_id){
        const session=validateSession(await stripe("/v1/checkout/sessions/"+encodeURIComponent(payment.stripe_checkout_session_id),"GET",undefined,undefined,true),payment,invoice,cents);
        if(!session)throw new StripeFailure(502);
        if(openSession(session,d.now())){
          if(!await stillPayable())return conflict("Invoice or payment account has changed.");
          const latest=await store.pending(invoice.invoice_id);
          if(!latest||!paymentMatches(latest,invoice,account,cents)||latest.payment_id!==payment.payment_id||latest.stripe_checkout_session_id!==session.id)return conflict();
          return reply({success:true,reused:true,payment_id:payment.payment_id,checkout_session_id:session.id,url:session.url},200);
        }
        if(session.status==="expired"&&session.payment_status==="unpaid"){
          if(!await store.expire(payment))return conflict();
          // Start a fresh attempt only on a subsequent request, after all checks.
          return conflict("The previous payment session expired. Please try again.");
        }
        d.log(checkoutUnavailableReason(session,d.now()));
        return conflict("This payment is awaiting confirmation or reconciliation.");
      }
      if(!canRetryUnresolved(payment.created_at,d.now()))return conflict();
      const business=await store.business(invoice.photographer_id)||"Photography services";
      const path="/client/invoices/"+invoice.invoice_id;
      const params=new URLSearchParams({
        mode:"payment",success_url:buildAppUrl(browser,path+"?payment=success&session_id={CHECKOUT_SESSION_ID}",origin??undefined),
        cancel_url:buildAppUrl(browser,path+"?payment=cancelled",origin??undefined),
        "payment_method_types[0]":"card",client_reference_id:invoice.invoice_id,
        "adaptive_pricing[enabled]":"false","automatic_tax[enabled]":"false",
        "line_items[0][price_data][currency]":"nzd",
        "line_items[0][price_data][product_data][name]":"Invoice "+invoice.invoice_number,
        "line_items[0][price_data][product_data][description]":business+" photography services",
        "line_items[0][price_data][unit_amount]":String(cents),"line_items[0][quantity]":"1",
        "payment_intent_data[description]":"LensFlow invoice "+invoice.invoice_number,
      });
      if(user.email)params.set("customer_email",user.email);
      for(const [k,v] of Object.entries({payment_id:payment.payment_id,invoice_id:invoice.invoice_id,client_id:client.client_id,photographer_id:invoice.photographer_id})){
        params.set("metadata["+k+"]",v);params.set("payment_intent_data[metadata]["+k+"]",v);
      }
      if(!await stillPayable())return conflict("Invoice or payment account has changed.");
      const latest=await store.pending(invoice.invoice_id);
      if(!latest||!paymentMatches(latest,invoice,account,cents)||latest.payment_id!==payment.payment_id||latest.stripe_checkout_session_id!==null)return conflict();
      // Stable key; never retire this attempt on ambiguous external failures.
      const session=validateSession(await stripe("/v1/checkout/sessions","POST",params,"lensflow-checkout-"+payment.payment_id,true),payment,invoice,cents);
      if(!session)throw new StripeFailure(502);
      // Persist even if the returned session is no longer open (e.g. idempotent replay).
      if(!await store.attach(payment,session.id))return conflict("Payment session could not be confirmed. Please try again.");
      if(!openSession(session,d.now())){
        d.log(checkoutUnavailableReason(session,d.now()));
        return conflict("This payment is awaiting confirmation or reconciliation.");
      }
      if(!await stillPayable())return conflict("Invoice or payment account has changed.");
      return reply({success:true,reused:false,payment_id:payment.payment_id,checkout_session_id:session.id,url:session.url},200);
    }catch(e){
      d.log(e instanceof StripeFailure?"checkout_stripe_failure":"checkout_request_failed");
      return reply({error:e instanceof StripeFailure?"Could not verify Stripe payment session. Please try again.":"Could not prepare invoice payment."},e instanceof StripeFailure?e.status:500);
    }
  };
}
