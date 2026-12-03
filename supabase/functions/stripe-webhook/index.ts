import { createClient } from "npm:@supabase/supabase-js@2.117.3";
import { createHandler } from "./handler.ts";
import { verifySignature } from "./signature.ts";
import type { StoredPayment } from "./reconciliation.ts";
import type { Invoice } from "../create-checkout-session/checkout.ts";

const auth={persistSession:false,autoRefreshToken:false,detectSessionInUrl:false};
const fields="payment_id,invoice_id,client_id,amount,currency,status,stripe_account_id,stripe_checkout_session_id,created_at,stripe_payment_intent_id,stripe_charge_id,paid_at";
Deno.serve(createHandler({
  env:name=>Deno.env.get(name),now:()=>Date.now(),verify:verifySignature,
  fetch:(input,init)=>fetch(input,init),log:code=>console.error("[stripe-webhook]",code),
  store:(url,key)=>{
    const db=createClient(url,key,{auth});
    function check(error:unknown){if(error)throw new Error("Database operation failed.");}
    return {
      async payment(session){
        const {data,error}=await db.from("payments").select(fields).eq("stripe_checkout_session_id",session).maybeSingle();
        check(error);return data as StoredPayment|null;
      },
      async invoice(id){
        const {data,error}=await db.from("invoices").select("invoice_id,client_id,photographer_id,invoice_number,total_amount,status").eq("invoice_id",id).maybeSingle();
        check(error);return data as Invoice|null;
      },
      async settle(p,e,paidAt){
        let q=db.from("payments").update({status:"successful",payment_method:"card",stripe_payment_intent_id:e.intent,stripe_charge_id:e.charge,paid_at:paidAt,updated_at:new Date().toISOString()})
          .eq("payment_id",p.payment_id).eq("invoice_id",p.invoice_id).eq("client_id",p.client_id)
          .eq("stripe_account_id",p.stripe_account_id!).eq("stripe_checkout_session_id",p.stripe_checkout_session_id!)
          .eq("amount",p.amount).eq("currency","NZD").eq("status","pending").is("paid_at",null);
        q=p.stripe_payment_intent_id===null?q.is("stripe_payment_intent_id",null):q.eq("stripe_payment_intent_id",p.stripe_payment_intent_id);
        q=p.stripe_charge_id===null?q.is("stripe_charge_id",null):q.eq("stripe_charge_id",p.stripe_charge_id);
        const {data,error}=await q.select("payment_id").maybeSingle();
        check(error);return data?.payment_id===p.payment_id;
      },
      async markInvoice(i){
        const {data,error}=await db.from("invoices").update({status:"paid",updated_at:new Date().toISOString()})
          .eq("invoice_id",i.invoice_id).eq("client_id",i.client_id).eq("photographer_id",i.photographer_id)
          .eq("total_amount",i.total_amount).eq("status",i.status).in("status",["sent","overdue"])
          .select("invoice_id").maybeSingle();
        check(error);return data?.invoice_id===i.invoice_id;
      },
      async expire(p){
        const {data,error}=await db.from("payments").update({status:"failed",updated_at:new Date().toISOString()})
          .eq("payment_id",p.payment_id).eq("invoice_id",p.invoice_id).eq("client_id",p.client_id)
          .eq("stripe_account_id",p.stripe_account_id!).eq("stripe_checkout_session_id",p.stripe_checkout_session_id!)
          .eq("amount",p.amount).eq("currency","NZD").eq("status","pending")
          .is("paid_at",null).is("stripe_payment_intent_id",null).is("stripe_charge_id",null)
          .select("payment_id").maybeSingle();
        check(error);return data?.payment_id===p.payment_id;
      },
    };
  },
}));
