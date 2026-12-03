import {createHandler} from "./handler.ts";
import type {Dependencies,Store} from "./handler.ts";
import type {Invoice,Payment} from "./checkout.ts";
const now=Date.parse("2026-12-03T00:00:00Z"),origin="http://localhost:5173",platform="acct_fixturePlatform",account="acct_fixtureMerchant",sid="cs_test_fixture",link="https://checkout.stripe.com/c/pay/"+sid+"#fixture";
const invoice:Invoice={invoice_id:"11111111-1111-4111-8111-111111111111",client_id:"22222222-2222-4222-8222-222222222222",photographer_id:"33333333-3333-4333-8333-333333333333",invoice_number:"INV-1",total_amount:"49.95",status:"sent"};
const payment:Payment={payment_id:"44444444-4444-4444-8444-444444444444",invoice_id:invoice.invoice_id,client_id:invoice.client_id,amount:"49.95",currency:"NZD",status:"pending",stripe_account_id:account,stripe_checkout_session_id:null,created_at:new Date(now).toISOString()};
const raw={id:sid,object:"checkout.session",livemode:false,mode:"payment",currency:"nzd",amount_total:4995,client_reference_id:invoice.invoice_id,metadata:{payment_id:payment.payment_id,invoice_id:invoice.invoice_id,client_id:invoice.client_id,photographer_id:invoice.photographer_id},status:"open",payment_status:"unpaid",url:link,expires_at:now/1000+600};
function eq(a:unknown,b:unknown){if(a!==b)throw Error("Unexpected result "+JSON.stringify([a,b]));}
function fixture(){
  const env:Record<string,string>={APP_ENV:"development",APP_BASE_URL:origin,ALLOWED_ORIGINS:origin,STRIPE_MODE:"test",STRIPE_SECRET_KEY:"sk_test_"+"fixture",EXPECTED_SUPABASE_PROJECT_REF:"dlkgkjhshybzhydfarhg",SUPABASE_URL:"https://dlkgkjhshybzhydfarhg.supabase.co",SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: "sb_publishable_fixture" }),SUPABASE_SECRET_KEYS: JSON.stringify({ default: "sb_secret_fixture" }),EXPECTED_STRIPE_ACCOUNT_ID:platform};
  const calls:string[]=[],logs:string[]=[];
  let pending:Payment|null=null,params=new URLSearchParams(),headers=new Headers();
  let response=()=>Response.json(raw);
  const store:Store={
    role:async()=> "client",
    client:async()=>({client_id:invoice.client_id,photographer_id:invoice.photographer_id,user_id:"fixture-user"}),
    invoice:async(id,client)=>{eq(id,invoice.invoice_id);eq(client,invoice.client_id);return invoice;},
    successful:async()=>false,
    connection:async()=>({stripe_account_id:account,charges_enabled:true}),
    business:async()=> "Fixture",
    pending:async()=>pending,
    insert:async()=>{calls.push("insert");pending={...payment};return pending;},
    expire:async()=>{calls.push("expire");pending=null;return true;},
    attach:async(p,id)=>{eq(p.payment_id,payment.payment_id);eq(id,sid);calls.push("attach");pending={...p,stripe_checkout_session_id:id};return true;},
  };
  const deps:Dependencies={env:n=>env[n],now:()=>now,log:c=>logs.push(c),authenticate:async(_u,_k,t)=>{eq(_u,env.SUPABASE_URL);eq(_k,"sb_publishable_fixture");calls.push("auth");return t==="fixture"?{id:"fixture-user",email:"fixture@example.test"}:null;},store:(url,key)=>{eq(url,env.SUPABASE_URL);eq(key,"sb_secret_fixture");return store;},
    fetch:async(i,o)=>{
      const u=String(i);eq(o?.redirect,"error");if(!o?.signal)throw Error("No timeout");
      if(u.endsWith("/v1/account")){calls.push("platform");return Response.json({id:platform});}
      if(u.endsWith("/v1/accounts/"+account)){calls.push("merchant");return Response.json({id:account,object:"account",charges_enabled:true});}
      headers=new Headers(o?.headers);eq(headers.get("Stripe-Account"),account);
      if(o?.method==="POST"){eq(u,"https://api.stripe.com/v1/checkout/sessions");calls.push("create");params=new URLSearchParams(String(o.body));}
      else{eq(u,"https://api.stripe.com/v1/checkout/sessions/"+sid);calls.push("retrieve");}
      return response();
    }};
  const run=(opts:{origin?:string|null;method?:string;auth?:string;body?:string;preflight?:boolean}={})=>{
    const h=new Headers();if(opts.origin!==null)h.set("Origin",opts.origin??origin);
    if(opts.auth!=="")h.set("Authorization",opts.auth??"Bearer fixture");if(opts.preflight)h.set("Access-Control-Request-Method","POST");
    const method=opts.method??"POST";return createHandler(deps)(new Request("https://example.test",{method,headers:h,body:method==="POST"?opts.body??JSON.stringify({invoice_id:invoice.invoice_id}):undefined}));
  };
  return {env,calls,logs,store,deps,run,setPending:(p:Payment|null)=>{pending=p;},getPending:()=>pending,setResponse:(fn:()=>Response)=>{response=fn;},params:()=>params,headers:()=>headers};
}
for(const origin of [null,"https://evil.test","https://lensflow-project.vercel.app"])Deno.test("origin denied "+origin,async()=>{const f=fixture();eq((await f.run({origin})).status,403);eq(f.calls.length,0);});
Deno.test("preflight",async()=>{const f=fixture();eq((await f.run({method:"OPTIONS",preflight:true})).status,204);eq(f.calls.length,0);});
Deno.test("GET denied",async()=>eq((await fixture().run({method:"GET"})).status,405));
for(const n of ["APP_ENV","STRIPE_SECRET_KEY","EXPECTED_STRIPE_ACCOUNT_ID","SUPABASE_SECRET_KEYS","SUPABASE_PUBLISHABLE_KEYS"])Deno.test("missing "+n,async()=>{const f=fixture();delete f.env[n];eq((await f.run()).status,500);eq(f.calls.length,0);});
Deno.test("live key denied",async()=>{const f=fixture();f.env.STRIPE_SECRET_KEY="sk_live_"+"fixture";eq((await f.run()).status,500);eq(f.calls.length,0);});
Deno.test("wrong project denied",async()=>{const f=fixture();f.env.SUPABASE_URL="https://ewlapshtppspvwbvbcfq.supabase.co";eq((await f.run()).status,500);eq(f.calls.length,0);});
for(const auth of ["","Basic fixture","Bearer invalid"])Deno.test("auth denied "+auth,async()=>{const f=fixture();eq((await f.run({auth})).status,401);eq(f.calls.includes("platform"),false);});
for(const body of ["not json","{}","null",JSON.stringify({invoice_id:"bad"})])Deno.test("bad body "+body,async()=>eq((await fixture().run({body})).status,400));
Deno.test("photographer role denied",async()=>{const f=fixture();f.store.role=async()=>"photographer";eq((await f.run()).status,403);});
Deno.test("missing client",async()=>{const f=fixture();f.store.client=async()=>null;eq((await f.run()).status,403);});
Deno.test("wrong client user",async()=>{const f=fixture();f.store.client=async()=>({client_id:invoice.client_id,photographer_id:invoice.photographer_id,user_id:"other"});eq((await f.run()).status,403);});
Deno.test("missing invoice",async()=>{const f=fixture();f.store.invoice=async()=>null;eq((await f.run()).status,404);});
for(const [n,change] of [["client",{client_id:"other"}],["photographer",{photographer_id:"other"}],["id",{invoice_id:"other"}]] as const)Deno.test("invoice ownership "+n,async()=>{const f=fixture();f.store.invoice=async()=>({...invoice,...change});eq((await f.run()).status,404);eq(f.calls.includes("platform"),false);});
for(const status of ["draft","paid","cancelled"])Deno.test("invoice status "+status,async()=>{const f=fixture();f.store.invoice=async()=>({...invoice,status});eq((await f.run()).status,409);});
Deno.test("invalid total",async()=>{const f=fixture();f.store.invoice=async()=>({...invoice,total_amount:0});eq((await f.run()).status,400);});
Deno.test("successful payment blocks checkout",async()=>{const f=fixture();f.store.successful=async()=>true;eq((await f.run()).status,409);eq(f.calls.includes("platform"),false);});
Deno.test("missing connection",async()=>{const f=fixture();f.store.connection=async()=>null;eq((await f.run()).status,409);});
Deno.test("cached disabled connection",async()=>{const f=fixture();f.store.connection=async()=>({stripe_account_id:account,charges_enabled:false});eq((await f.run()).status,409);});
Deno.test("wrong platform",async()=>{const f=fixture();f.deps.fetch=async()=>Response.json({id:"acct_wrong"});eq((await f.run()).status,503);eq(f.calls.includes("insert"),false);});
Deno.test("Stripe disables charges",async()=>{const f=fixture();f.deps.fetch=async(i)=>Response.json(String(i).endsWith("/v1/account")?{id:platform}:{id:account,object:"account",charges_enabled:false});eq((await f.run()).status,409);eq(f.calls.includes("insert"),false);});
Deno.test("create ignores browser amount, account and redirects",async()=>{const f=fixture();const r=await f.run({body:JSON.stringify({invoice_id:invoice.invoice_id,amount:1,stripe_account_id:"acct_other",success_url:"https://evil.test"})});eq(r.status,200);eq((await r.json()).url,link);eq(f.params().get("line_items[0][price_data][unit_amount]"),"4995");eq(f.params().get("success_url"),origin+"/client/invoices/"+invoice.invoice_id+"?payment=success&session_id={CHECKOUT_SESSION_ID}");eq(f.params().get("adaptive_pricing[enabled]"),"false");eq(f.params().get("metadata[payment_id]"),payment.payment_id);eq(f.headers().get("Idempotency-Key"),"lensflow-checkout-"+payment.payment_id);eq(f.calls.join(","),"auth,platform,merchant,insert,create,attach");eq(r.headers.get("Cache-Control"),"no-store");});
Deno.test("reuse existing open session",async()=>{const f=fixture();f.setPending({...payment,stripe_checkout_session_id:sid});const r=await f.run();eq(r.status,200);eq((await r.json()).reused,true);eq(f.calls.includes("create"),false);});
Deno.test("expired unpaid retired, no new creation",async()=>{const f=fixture();f.setPending({...payment,stripe_checkout_session_id:sid});f.setResponse(()=>Response.json({...raw,status:"expired",url:null}));eq((await f.run()).status,409);eq(f.calls.includes("expire"),true);eq(f.calls.includes("create"),false);});
Deno.test("complete session retained",async()=>{const f=fixture();f.setPending({...payment,stripe_checkout_session_id:sid});f.setResponse(()=>Response.json({...raw,status:"complete",payment_status:"paid",url:null}));eq((await f.run()).status,409);eq(f.calls.includes("expire"),false);eq(f.calls.includes("create"),false);});
Deno.test("old unresolved attempt blocked",async()=>{const f=fixture();f.setPending({...payment,created_at:new Date(now-24*3600000).toISOString()});eq((await f.run()).status,409);eq(f.calls.includes("create"),false);});
Deno.test("pending amount mismatch blocked",async()=>{const f=fixture();f.setPending({...payment,amount:1});eq((await f.run()).status,409);eq(f.calls.includes("create"),false);});
Deno.test("insert conflict reuses raced session",async()=>{const f=fixture();f.store.insert=async()=>{f.setPending({...payment,stripe_checkout_session_id:sid});return null;};eq((await f.run()).status,200);eq(f.calls.includes("create"),false);});
Deno.test("insert conflict wrong amount blocked",async()=>{const f=fixture();f.store.insert=async()=>{f.setPending({...payment,amount:1});return null;};eq((await f.run()).status,409);eq(f.calls.includes("create"),false);});
Deno.test("Stripe failure preserves pending",async()=>{const f=fixture();f.setResponse(()=>Response.json({error:{message:"private"}},{status:500}));const r=await f.run();eq(r.status,502);eq((await r.text()).includes("private"),false);eq(f.getPending()?.status,"pending");eq(f.calls.includes("expire"),false);});
Deno.test("timeout preserves pending",async()=>{const f=fixture();f.setResponse(()=>{throw new DOMException("private","TimeoutError");});eq((await f.run()).status,504);eq(f.getPending()?.status,"pending");});
Deno.test("wrong session amount does not attach",async()=>{const f=fixture();f.setResponse(()=>Response.json({...raw,amount_total:1}));eq((await f.run()).status,502);eq(f.calls.includes("attach"),false);});
Deno.test("unsafe checkout URL never returned",async()=>{const f=fixture();f.setResponse(()=>Response.json({...raw,url:"https://evil.test"}));const r=await f.run();eq(r.status,409);eq((await r.text()).includes("evil.test"),false);});
Deno.test("attach conflict no URL",async()=>{const f=fixture();f.store.attach=async()=>false;eq((await f.run()).status,409);});
Deno.test("expire conflict no new attempt",async()=>{const f=fixture();f.setPending({...payment,stripe_checkout_session_id:sid});f.setResponse(()=>Response.json({...raw,status:"expired"}));f.store.expire=async()=>false;eq((await f.run()).status,409);eq(f.calls.includes("create"),false);});
Deno.test("invoice changes before creation",async()=>{const f=fixture();let n=0;f.store.invoice=async()=>++n===1?invoice:{...invoice,status:"paid"};eq((await f.run()).status,409);eq(f.calls.includes("create"),false);});
Deno.test("database failure sanitised",async()=>{const f=fixture();f.store.pending=async()=>{throw Error("private database error");};const r=await f.run();eq(r.status,500);eq((await r.text()).includes("private"),false);});

Deno.test("swapped Supabase keys rejected before authentication",async()=>{const f=fixture();f.env.SUPABASE_PUBLISHABLE_KEYS=JSON.stringify({default:"sb_secret_fixture"});f.env.SUPABASE_SECRET_KEYS=JSON.stringify({default:"sb_publishable_fixture"});eq((await f.run()).status,500);eq(f.calls.length,0);});
