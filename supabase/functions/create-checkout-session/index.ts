import { createClient } from "npm:@supabase/supabase-js@2.117.3";
import { createHandler } from "./handler.ts";
import type { Payment } from "./checkout.ts";
const auth={persistSession:false,autoRefreshToken:false,detectSessionInUrl:false};
const fields="payment_id,invoice_id,client_id,amount,currency,status,stripe_account_id,stripe_checkout_session_id,created_at";
Deno.serve(createHandler({
  env:name=>Deno.env.get(name),now:()=>Date.now(),fetch:(input,init)=>fetch(input,init),
  log:code=>console.error("[create-checkout-session]",code),
  authenticate:async(url,key,token)=>{
    const client=createClient(url,key,{auth});
    const {data,error}=await client.auth.getUser(token);
    return error||!data.user||data.user.is_anonymous?null:{id:data.user.id,email:data.user.email};
  },
  store:(url,key)=>{
    const db=createClient(url,key,{auth});
    function check(error:unknown){if(error)throw new Error("Database operation failed.");}
    const filter=(p:Payment)=>db.from("payments").update({status:"failed",updated_at:new Date().toISOString()})
      .eq("payment_id",p.payment_id).eq("invoice_id",p.invoice_id).eq("client_id",p.client_id)
      .eq("stripe_account_id",p.stripe_account_id!).eq("status","pending").eq("amount",p.amount).eq("currency","NZD");
    return {
      async role(id){const {data,error}=await db.from("profiles").select("role").eq("user_id",id).maybeSingle();check(error);return data?.role??null;},
      async client(id){const {data,error}=await db.from("clients").select("client_id,user_id,photographer_id").eq("user_id",id).maybeSingle();check(error);return data;},
      async invoice(id,client){const {data,error}=await db.from("invoices").select("invoice_id,client_id,photographer_id,invoice_number,total_amount,status").eq("invoice_id",id).eq("client_id",client).maybeSingle();check(error);return data;},
      async successful(id){const {data,error}=await db.from("payments").select("payment_id").eq("invoice_id",id).eq("status","successful").limit(1).maybeSingle();check(error);return !!data;},
      async connection(id){const {data,error}=await db.from("photographer_stripe_accounts").select("stripe_account_id,charges_enabled").eq("photographer_id",id).maybeSingle();check(error);return data;},
      async business(id){const {data,error}=await db.from("photographer_profiles").select("business_name").eq("photographer_id",id).maybeSingle();check(error);return data?.business_name??null;},
      async pending(id){const {data,error}=await db.from("payments").select(fields).eq("invoice_id",id).eq("status","pending").maybeSingle();check(error);return data as Payment|null;},
      async insert(i,account){
        const {data,error}=await db.from("payments").insert({invoice_id:i.invoice_id,client_id:i.client_id,amount:i.total_amount,currency:"NZD",status:"pending",stripe_account_id:account}).select(fields).single();
        if(error?.code==="23505")return null;check(error);return data as Payment|null;
      },
      async expire(p){
        if(!p.stripe_checkout_session_id)return false;
        const {data,error}=await filter(p).eq("stripe_checkout_session_id",p.stripe_checkout_session_id).select("payment_id").maybeSingle();
        check(error);return data?.payment_id===p.payment_id;
      },
      async attach(p,id){
        const {data,error}=await db.from("payments").update({stripe_checkout_session_id:id,updated_at:new Date().toISOString()})
          .eq("payment_id",p.payment_id).eq("invoice_id",p.invoice_id).eq("client_id",p.client_id)
          .eq("stripe_account_id",p.stripe_account_id!).eq("status","pending").eq("amount",p.amount).eq("currency","NZD")
          .is("stripe_checkout_session_id",null).select("payment_id").maybeSingle();
        check(error);if(data?.payment_id===p.payment_id)return true;
        const result=await db.from("payments").select("payment_id").eq("payment_id",p.payment_id).eq("invoice_id",p.invoice_id).eq("client_id",p.client_id)
          .eq("stripe_account_id",p.stripe_account_id!).eq("status","pending").eq("amount",p.amount).eq("currency","NZD").eq("stripe_checkout_session_id",id).maybeSingle();
        check(result.error);return result.data?.payment_id===p.payment_id;
      },
    };
  },
}));
