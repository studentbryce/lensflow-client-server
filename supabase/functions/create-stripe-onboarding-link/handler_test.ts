import { createHandler, isTrustedOnboardingUrl } from "./handler.ts";
import type { Dependencies, Store } from "./handler.ts";
const origin = "http://localhost:5173";
const second = "http://127.0.0.1:5173";
const link = "https://connect.stripe.com/setup/s/fixture";
const platform = "acct_fixturePlatform";
const connected = "acct_fixtureMerchant";
function equal(a: unknown,b: unknown) { if(a!==b) throw new Error("Unexpected result: "+JSON.stringify([a,b])); }
function fixture() {
  const env: Record<string,string> = {
    APP_ENV:"development",APP_BASE_URL:origin,ALLOWED_ORIGINS:origin+","+second,
    STRIPE_MODE:"test",STRIPE_SECRET_KEY:"sk_test_"+"fixture",
    EXPECTED_SUPABASE_PROJECT_REF:"dlkgkjhshybzhydfarhg",SUPABASE_URL:"https://dlkgkjhshybzhydfarhg.supabase.co",
    SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: "sb_publishable_fixture" }),SUPABASE_SECRET_KEYS: JSON.stringify({ default: "sb_secret_fixture" }),EXPECTED_STRIPE_ACCOUNT_ID:platform,
  };
  const calls: string[] = [], logs: string[] = [];
  let body: { account?:string; use_case?:{type:string;account_onboarding:{return_url:string;refresh_url:string;configurations:string[]}} } = {};
  const store: Store = {
    role: async id=>{equal(id,"user-fixture");calls.push("role");return "photographer";},
    photographer: async id=>{equal(id,"user-fixture");calls.push("photographer");return {photographer_id:"photographer-fixture",user_id:id};},
    account: async id=>{equal(id,"photographer-fixture");calls.push("account");return connected;},
  };
  const deps: Dependencies = {
    env:name=>env[name],
    authenticate:async (_url,_key,token)=>{equal(_url,env.SUPABASE_URL);equal(_key,"sb_publishable_fixture");calls.push("auth");return token==="fixture-token"?"user-fixture":null;},
    store:(url,key)=>{equal(url,env.SUPABASE_URL);equal(key,"sb_secret_fixture");calls.push("store");return store;},
    log:code=>logs.push(code),
    fetch:async(input,init)=>{
      equal(init?.redirect,"error");
      if(!init?.signal) throw new Error("Missing timeout");
      if(String(input).endsWith("/v1/account")) {calls.push("platform");return Response.json({id:platform});}
      equal(String(input),"https://api.stripe.com/v2/core/account_links");
      equal(init?.method,"POST");
      calls.push("link");body=JSON.parse(String(init?.body));
      return Response.json({url:link,account:connected});
    },
  };
  const run=(opts:{origin?:string|null;method?:string;auth?:string;preflight?:boolean;body?:string}={})=>{
    const headers=new Headers();
    if(opts.origin!==null)headers.set("Origin",opts.origin??origin);
    if(opts.auth!=="")headers.set("Authorization",opts.auth??"Bearer fixture-token");
    if(opts.preflight)headers.set("Access-Control-Request-Method","POST");
    return createHandler(deps)(new Request("https://example.test",{method:opts.method??"POST",headers,body:opts.body}));
  };
  const stripeResponse=(response:()=>Response|Promise<Response>)=>{const original=deps.fetch;deps.fetch=async(i,o)=>String(i).endsWith("/v1/account")?original(i,o):response();};
  return {env,calls,logs,store,deps,run,stripeResponse,getBody:()=>body};
}
for(const bad of [null,"https://evil.test","https://lensflow-project.vercel.app"])Deno.test("denied origin "+bad,async()=>{const f=fixture();equal((await f.run({origin:bad})).status,403);equal(f.calls.length,0);});
Deno.test("preflight has no side effects",async()=>{const f=fixture();equal((await f.run({method:"OPTIONS",preflight:true})).status,204);equal(f.calls.length,0);});
Deno.test("GET rejected",async()=>equal((await fixture().run({method:"GET"})).status,405));
for(const name of ["APP_ENV","STRIPE_SECRET_KEY","EXPECTED_STRIPE_ACCOUNT_ID","SUPABASE_SECRET_KEYS","SUPABASE_PUBLISHABLE_KEYS"])Deno.test("missing "+name,async()=>{const f=fixture();delete f.env[name];equal((await f.run()).status,500);equal(f.calls.length,0);});
Deno.test("live key rejected",async()=>{const f=fixture();f.env.STRIPE_SECRET_KEY="sk_live_"+"fixture";equal((await f.run()).status,500);equal(f.calls.length,0);});
Deno.test("wrong database denied",async()=>{const f=fixture();f.env.SUPABASE_URL="https://ewlapshtppspvwbvbcfq.supabase.co";equal((await f.run()).status,500);equal(f.calls.length,0);});
for(const auth of ["","Basic fixture","Bearer invalid"])Deno.test("invalid authentication "+auth,async()=>{const f=fixture();equal((await f.run({auth})).status,401);equal(f.calls.includes("store"),false);});
Deno.test("client role forbidden",async()=>{const f=fixture();f.store.role=async()=>"client";equal((await f.run()).status,403);equal(f.calls.includes("platform"),false);});
Deno.test("missing photographer denied",async()=>{const f=fixture();f.store.photographer=async()=>null;equal((await f.run()).status,403);});
Deno.test("wrong owner denied",async()=>{const f=fixture();f.store.photographer=async()=>({photographer_id:"other",user_id:"other"});equal((await f.run()).status,403);});
Deno.test("missing connected account",async()=>{const f=fixture();f.store.account=async()=>null;equal((await f.run()).status,400);equal(f.calls.includes("platform"),false);});
for(const id of ["invalid",platform])Deno.test("invalid stored account "+id,async()=>{const f=fixture();f.store.account=async()=>id;equal((await f.run()).status,500);equal(f.calls.includes("platform"),false);});
Deno.test("wrong sandbox",async()=>{const f=fixture();f.deps.fetch=async()=>Response.json({id:"acct_wrong"});equal((await f.run()).status,503);});
Deno.test("platform check failure",async()=>{const f=fixture();f.deps.fetch=async()=>{throw new Error("private");};equal((await f.run()).status,503);});
Deno.test("trusted link and server owned parameters",async()=>{const f=fixture();const r=await f.run({origin:second,body:JSON.stringify({account:"acct_other",return_url:"https://evil.test"})});equal(r.status,200);equal((await r.json()).url,link);equal(r.headers.get("Cache-Control"),"no-store");equal(f.getBody().account,connected);equal(f.getBody().use_case?.type,"account_onboarding");equal(f.getBody().use_case?.account_onboarding.return_url,second+"/photographer/settings?tab=payments&stripe=return");equal(f.getBody().use_case?.account_onboarding.refresh_url,second+"/photographer/settings?tab=payments&stripe=refresh");equal(f.getBody().use_case?.account_onboarding.configurations.join(","),"merchant");equal(f.calls.join(","),"auth,store,role,photographer,account,platform,link");equal(f.logs.length,0);});
for(const url of [undefined,"http://connect.stripe.com/setup/s/fixture","https://connect.stripe.com.evil.test/setup/s/fixture","https://evil.test/setup/s/fixture","https://user@connect.stripe.com/setup/s/fixture","https://connect.stripe.com:8443/setup/s/fixture","https://connect.stripe.com/other","https://connect.stripe.com/setup/","https://connect.stripe.com/setup/s/fixture#fragment"])Deno.test("invalid link "+url,async()=>{const f=fixture();f.stripeResponse(()=>Response.json({url}));equal((await f.run()).status,502);});
Deno.test("live response rejected",async()=>{const f=fixture();f.stripeResponse(()=>Response.json({url:link,livemode:true}));equal((await f.run()).status,502);});
Deno.test("wrong response account rejected",async()=>{const f=fixture();f.stripeResponse(()=>Response.json({url:link,account:"acct_other"}));equal((await f.run()).status,502);});
Deno.test("Stripe error sanitised",async()=>{const f=fixture();f.stripeResponse(()=>Response.json({error:{message:"private"}},{status:400}));const r=await f.run();equal(r.status,502);equal((await r.text()).includes("private"),false);equal(f.logs.join(","),"stripe_onboarding_rejected");});
Deno.test("Stripe timeout",async()=>{const f=fixture();f.stripeResponse(()=>{throw new DOMException("private","TimeoutError");});equal((await f.run()).status,504);});
Deno.test("malformed JSON",async()=>{const f=fixture();f.stripeResponse(()=>new Response("not JSON"));equal((await f.run()).status,502);});
Deno.test("database lookup error sanitised",async()=>{const f=fixture();f.store.account=async()=>{throw new Error("private database error");};const r=await f.run();equal(r.status,500);equal((await r.text()).includes("private"),false);});
Deno.test("valid Stripe URL accepted",()=>equal(isTrustedOnboardingUrl(link),true));

Deno.test("swapped Supabase keys rejected before authentication",async()=>{const f=fixture();f.env.SUPABASE_PUBLISHABLE_KEYS=JSON.stringify({default:"sb_secret_fixture"});f.env.SUPABASE_SECRET_KEYS=JSON.stringify({default:"sb_publishable_fixture"});equal((await f.run()).status,500);equal(f.calls.length,0);});
