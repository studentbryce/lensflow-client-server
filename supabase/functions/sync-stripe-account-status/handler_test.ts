import { createHandler, parseStatus } from "./handler.ts";
import type { Dependencies, Store, Status, Connection } from "./handler.ts";
const origin="http://localhost:5173", platform="acct_fixturePlatform", account="acct_fixtureMerchant";
const connection: Connection={stripe_account_id:account,updated_at:"2026-12-03T00:00:00Z"};
const status: Status={charges_enabled:true,payouts_enabled:false,details_submitted:true};
const stripeData={id:account,object:"account",...status};
function eq(a:unknown,b:unknown){if(a!==b)throw new Error("Unexpected result "+JSON.stringify([a,b]));}
function fixture(){
  const env:Record<string,string>={APP_ENV:"development",APP_BASE_URL:origin,ALLOWED_ORIGINS:origin,STRIPE_MODE:"test",STRIPE_SECRET_KEY:"sk_test_"+"fixture",EXPECTED_SUPABASE_PROJECT_REF:"dlkgkjhshybzhydfarhg",SUPABASE_URL:"https://dlkgkjhshybzhydfarhg.supabase.co",SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: "sb_publishable_fixture" }),SUPABASE_SECRET_KEYS: JSON.stringify({ default: "sb_secret_fixture" }),EXPECTED_STRIPE_ACCOUNT_ID:platform};
  const calls:string[]=[],logs:string[]=[];
  let saved:Status|undefined;
  const store:Store={
    role:async id=>{eq(id,"user-fixture");calls.push("role");return "photographer";},
    photographer:async id=>{eq(id,"user-fixture");calls.push("photographer");return {photographer_id:"photographer-fixture",user_id:id};},
    account:async id=>{eq(id,"photographer-fixture");calls.push("account");return connection;},
    save:async(id,prior,value)=>{eq(id,"photographer-fixture");eq(prior.stripe_account_id,account);eq(prior.updated_at,connection.updated_at);calls.push("save");saved=value;return true;},
  };
  const deps:Dependencies={env:name=>env[name],authenticate:async(_u,_k,t)=>{eq(_u,env.SUPABASE_URL);eq(_k,"sb_publishable_fixture");calls.push("auth");return t==="fixture"?"user-fixture":null;},store:(url,key)=>{eq(url,env.SUPABASE_URL);eq(key,"sb_secret_fixture");calls.push("store");return store;},log:c=>logs.push(c),fetch:async(i,o)=>{
    eq(o?.redirect,"error");if(!o?.signal)throw new Error("missing timeout");
    if(String(i).endsWith("/v1/account")){calls.push("platform");return Response.json({id:platform});}
    eq(String(i),"https://api.stripe.com/v1/accounts/"+account);eq(o?.method,"GET");eq(new Headers(o?.headers).get("Stripe-Version"),"2026-07-29.dahlia");calls.push("stripe");return Response.json(stripeData);
  }};
  const run=(opts:{origin?:string|null;method?:string;auth?:string;body?:string;preflight?:boolean}={})=>{
    const headers=new Headers();if(opts.origin!==null)headers.set("Origin",opts.origin??origin);
    if(opts.auth!=="")headers.set("Authorization",opts.auth??"Bearer fixture");
    if(opts.preflight)headers.set("Access-Control-Request-Method","POST");
    return createHandler(deps)(new Request("https://example.test",{method:opts.method??"POST",headers,body:opts.body}));
  };
  const response=(fn:()=>Response|Promise<Response>)=>{const original=deps.fetch;deps.fetch=async(i,o)=>String(i).endsWith("/v1/account")?original(i,o):fn();};
  return {env,store,deps,calls,logs,run,response,saved:()=>saved};
}
for(const origin of [null,"https://evil.test","https://lensflow-project.vercel.app"])Deno.test("origin rejected "+origin,async()=>{const f=fixture();eq((await f.run({origin})).status,403);eq(f.calls.length,0);});
Deno.test("preflight no dependency calls",async()=>{const f=fixture();eq((await f.run({method:"OPTIONS",preflight:true})).status,204);eq(f.calls.length,0);});
Deno.test("GET denied",async()=>eq((await fixture().run({method:"GET"})).status,405));
for(const name of ["APP_ENV","STRIPE_SECRET_KEY","EXPECTED_STRIPE_ACCOUNT_ID","SUPABASE_SECRET_KEYS","SUPABASE_PUBLISHABLE_KEYS"])Deno.test("missing "+name,async()=>{const f=fixture();delete f.env[name];eq((await f.run()).status,500);eq(f.calls.length,0);});
Deno.test("live key denied",async()=>{const f=fixture();f.env.STRIPE_SECRET_KEY="sk_live_"+"fixture";eq((await f.run()).status,500);eq(f.calls.length,0);});
Deno.test("wrong database denied",async()=>{const f=fixture();f.env.SUPABASE_URL="https://ewlapshtppspvwbvbcfq.supabase.co";eq((await f.run()).status,500);eq(f.calls.length,0);});
for(const auth of ["","Basic fixture","Bearer invalid"])Deno.test("auth denied "+auth,async()=>{const f=fixture();eq((await f.run({auth})).status,401);eq(f.calls.includes("store"),false);});
Deno.test("client denied",async()=>{const f=fixture();f.store.role=async()=>"client";eq((await f.run()).status,403);eq(f.calls.includes("platform"),false);});
Deno.test("missing photographer",async()=>{const f=fixture();f.store.photographer=async()=>null;eq((await f.run()).status,403);});
Deno.test("wrong photographer owner",async()=>{const f=fixture();f.store.photographer=async()=>({photographer_id:"other",user_id:"other"});eq((await f.run()).status,403);});
Deno.test("missing connection",async()=>{const f=fixture();f.store.account=async()=>null;eq((await f.run()).status,400);eq(f.calls.includes("platform"),false);});
for(const id of ["invalid",platform])Deno.test("invalid stored account "+id,async()=>{const f=fixture();f.store.account=async()=>({...connection,stripe_account_id:id});eq((await f.run()).status,500);eq(f.calls.includes("platform"),false);});
Deno.test("wrong Stripe sandbox",async()=>{const f=fixture();f.deps.fetch=async()=>Response.json({id:"acct_wrong"});eq((await f.run()).status,503);eq(f.saved(),undefined);});
Deno.test("platform unavailable",async()=>{const f=fixture();f.deps.fetch=async()=>{throw new Error("private");};eq((await f.run()).status,503);eq(f.saved(),undefined);});
Deno.test("success ignores client flags and account id",async()=>{const f=fixture();const r=await f.run({body:JSON.stringify({stripe_account_id:"acct_other",charges_enabled:false,payouts_enabled:true,details_submitted:false})});eq(r.status,200);eq(f.calls.join(","),"auth,store,role,photographer,account,platform,stripe,save");eq(JSON.stringify(f.saved()),JSON.stringify(status));const b=await r.json();eq(b.stripe_account_id,account);eq(b.payouts_enabled,false);eq(r.headers.get("Cache-Control"),"no-store");});
Deno.test("false flags remain false",async()=>{const f=fixture();f.response(()=>Response.json({...stripeData,charges_enabled:false,payouts_enabled:false,details_submitted:false}));eq((await f.run()).status,200);eq(f.saved()?.charges_enabled,false);});
for(const [name,data] of [["wrong ID",{...stripeData,id:"acct_other"}],["wrong object",{...stripeData,object:"customer"}],["live response",{...stripeData,livemode:true}],["invalid mode",{...stripeData,livemode:"false"}],["missing charges",{...stripeData,charges_enabled:undefined}],["string payouts",{...stripeData,payouts_enabled:"false"}],["null details",{...stripeData,details_submitted:null}],["null response",null]] as const)Deno.test(name,async()=>{const f=fixture();f.response(()=>Response.json(data));eq((await f.run()).status,502);eq(f.saved(),undefined);});
Deno.test("explicit sandbox flag accepted",()=>eq(parseStatus({...stripeData,livemode:false},account)?.charges_enabled,true));
Deno.test("Stripe error sanitised",async()=>{const f=fixture();f.response(()=>Response.json({error:{message:"private"}},{status:400}));const r=await f.run();eq(r.status,502);eq((await r.text()).includes("private"),false);eq(f.saved(),undefined);});
Deno.test("Stripe timeout no update",async()=>{const f=fixture();f.response(()=>{throw new DOMException("private","TimeoutError");});eq((await f.run()).status,504);eq(f.saved(),undefined);});
Deno.test("malformed JSON no update",async()=>{const f=fixture();f.response(()=>new Response("not JSON"));eq((await f.run()).status,502);eq(f.saved(),undefined);});
Deno.test("database update failure",async()=>{const f=fixture();f.store.save=async()=>{throw new Error("private");};const r=await f.run();eq(r.status,500);eq((await r.text()).includes("private"),false);});
Deno.test("zero updated rows reports conflict",async()=>{const f=fixture();f.store.save=async()=>false;eq((await f.run()).status,409);});
Deno.test("database lookup failure sanitised",async()=>{const f=fixture();f.store.account=async()=>{throw new Error("private");};const r=await f.run();eq(r.status,500);eq((await r.text()).includes("private"),false);});

Deno.test("swapped Supabase keys rejected before authentication",async()=>{const f=fixture();f.env.SUPABASE_PUBLISHABLE_KEYS=JSON.stringify({default:"sb_secret_fixture"});f.env.SUPABASE_SECRET_KEYS=JSON.stringify({default:"sb_publishable_fixture"});eq((await f.run()).status,500);eq(f.calls.length,0);});
