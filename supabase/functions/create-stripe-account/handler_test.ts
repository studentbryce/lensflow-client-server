import { createHandler } from "./handler.ts";
import type { Account, Dependencies, Photographer } from "./handler.ts";

const origin = "http://localhost:5173";
const values: Record<string, string> = {
  APP_ENV: "development", APP_BASE_URL: origin, ALLOWED_ORIGINS: origin,
  STRIPE_MODE: "test", STRIPE_SECRET_KEY: "sk_test_" + "fixture",
  EXPECTED_SUPABASE_PROJECT_REF: "dlkgkjhshybzhydfarhg",
  SUPABASE_URL: "https://dlkgkjhshybzhydfarhg.supabase.co",
  SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: "sb_publishable_fixture" }), SUPABASE_SECRET_KEYS: JSON.stringify({ default: "sb_secret_fixture" }),
  EXPECTED_STRIPE_ACCOUNT_ID: "acct_fixturePlatform",
};
const account: Account = { stripe_account_id: "acct_fixtureMerchant", charges_enabled: false, payouts_enabled: false, details_submitted: false };
const photographer: Photographer = { photographer_id: "photographer-fixture", user_id: "user-fixture", email: "test@example.test", business_name: "Fixture" };
function equal(a: unknown, b: unknown) {
  if (a !== b) throw new Error("Unexpected result: " + JSON.stringify([a,b]));
}
function fixture() {
  const env = { ...values };
  const calls: string[] = [];
  const logs: string[] = [];
  let saved: Account | null = null;
  let body: Record<string, unknown> = {};
  let key: string | null = null;
  const store = {
    role: async (_id: string): Promise<string | null> => { calls.push("role"); return "photographer"; },
    photographer: async (_id: string): Promise<Photographer | null> => { calls.push("photographer"); return photographer; },
    existing: async (_id: string): Promise<Account | null> => { calls.push("existing"); return saved; },
    save: async (_id: string, value: Account): Promise<Account> => { calls.push("save"); saved = value; return value; },
  };
  const deps: Dependencies = {
    env: name => env[name],
    authenticate: async (_url, _key, token) => { equal(_url, env.SUPABASE_URL); equal(_key, "sb_publishable_fixture"); calls.push("auth"); return token === "fixture-token" ? "user-fixture" : null; },
    store: (url, key) => { equal(url, env.SUPABASE_URL); equal(key, "sb_secret_fixture"); calls.push("store"); return store; },
    log: code => logs.push(code),
    fetch: async (input, init) => {
      const url = String(input);
      if (url.endsWith("/v1/account")) { calls.push("platform"); return Response.json({ id: "acct_fixturePlatform" }); }
      calls.push("stripe");
      equal(url, "https://api.stripe.com/v2/core/accounts");
      equal(init?.redirect, "error");
      if (!init?.signal) throw new Error("Missing timeout.");
      key = new Headers(init.headers).get("Idempotency-Key");
      body = JSON.parse(String(init.body));
      return Response.json({ id: account.stripe_account_id, livemode: false });
    },
  };
  const run = (options: { method?: string; origin?: string; auth?: string; preflight?: boolean; body?: string } = {}) => {
    const headers = new Headers({ Origin: options.origin ?? origin });
    if (options.auth !== "") headers.set("Authorization", options.auth ?? "Bearer fixture-token");
    if (options.preflight) headers.set("Access-Control-Request-Method", "POST");
    return createHandler(deps)(new Request("https://example.test", { method: options.method ?? "POST", headers, body: options.body }));
  };
  return { env, deps, calls, logs, store, run, getBody: () => body, getKey: () => key, setSaved: (a: Account) => { saved = a; } };
}
Deno.test("origin denied before auth", async () => { const f=fixture(); equal((await f.run({origin:"https://evil.test"})).status,403); equal(f.calls.length,0); });
Deno.test("preflight does not access dependencies", async () => { const f=fixture(); equal((await f.run({method:"OPTIONS",preflight:true})).status,204); equal(f.calls.length,0); });
Deno.test("GET rejected", async () => equal((await fixture().run({method:"GET"})).status,405));
for (const name of ["STRIPE_SECRET_KEY","EXPECTED_STRIPE_ACCOUNT_ID","SUPABASE_SECRET_KEYS","SUPABASE_PUBLISHABLE_KEYS","APP_ENV"]) {
  Deno.test("missing "+name, async () => { const f=fixture(); delete f.env[name]; equal((await f.run()).status,500); equal(f.calls.length,0); });
}
Deno.test("live key rejected", async () => {const f=fixture(); f.env.STRIPE_SECRET_KEY="sk_live_"+"fixture"; equal((await f.run()).status,500); equal(f.calls.length,0);});
Deno.test("wrong Supabase target", async () => {const f=fixture(); f.env.SUPABASE_URL="https://ewlapshtppspvwbvbcfq.supabase.co"; equal((await f.run()).status,500); equal(f.calls.length,0);});
Deno.test("missing token", async () => { const f=fixture(); equal((await f.run({auth:""})).status,401); equal(f.calls.length,0); });
Deno.test("invalid bearer", async () => {const f=fixture(); equal((await f.run({auth:"Basic fixture"})).status,401); equal(f.calls.length,0);});
Deno.test("invalid session", async () => { const f=fixture(); equal((await f.run({auth:"Bearer wrong"})).status,401); equal(f.calls.join(","),"auth"); });
Deno.test("client forbidden", async () => {const f=fixture(); f.store.role=async()=>"client"; equal((await f.run()).status,403); equal(f.calls.includes("platform"),false);});
Deno.test("missing photographer", async () => {const f=fixture(); f.store.photographer=async()=>null; equal((await f.run()).status,403); equal(f.calls.includes("platform"),false);});
Deno.test("mismatched photographer owner", async () => {const f=fixture(); f.store.photographer=async()=>({...photographer,user_id:"other"}); equal((await f.run()).status,403); equal(f.calls.includes("platform"),false);});
Deno.test("existing account no Stripe mutation", async () => {const f=fixture(); f.setSaved(account); equal((await f.run()).status,200); equal(f.calls.includes("platform"),false);});
Deno.test("wrong sandbox no creation", async () => {const f=fixture(); f.deps.fetch=async()=>Response.json({id:"acct_other"}); equal((await f.run()).status,503); equal(f.calls.includes("save"),false);});
Deno.test("sandbox check unavailable", async () => {const f=fixture(); f.deps.fetch=async()=>{throw new Error("private");}; equal((await f.run()).status,503); equal(f.calls.includes("save"),false);});
Deno.test("new account uses trusted data and stable key", async () => {const f=fixture(); const r=await f.run({body:JSON.stringify({photographer_id:"other",email:"other@example.test"})}); equal(r.status,201); equal(f.calls.join(","),"auth,store,role,photographer,existing,platform,stripe,save"); equal(f.getBody().contact_email,photographer.email); equal(f.getKey(),"lensflow-photographer-"+photographer.photographer_id); equal((await r.json()).stripe_account_id,account.stripe_account_id);});
for (const [name,data] of [["missing id",{}],["live account",{id:account.stripe_account_id,livemode:true}],["missing mode",{id:account.stripe_account_id}],["invalid id",{id:"bad",livemode:false}]] as const) {
  Deno.test(name,async()=>{const f=fixture(); const original=f.deps.fetch; f.deps.fetch=async(i,o)=>String(i).endsWith("/v1/account")?original(i,o):Response.json(data); equal((await f.run()).status,502); equal(f.calls.includes("save"),false);});
}
Deno.test("Stripe error sanitised",async()=>{const f=fixture();const original=f.deps.fetch;f.deps.fetch=async(i,o)=>String(i).endsWith("/v1/account")?original(i,o):Response.json({error:{message:"private stripe detail"}},{status:400});const r=await f.run();equal(r.status,502);equal((await r.text()).includes("private"),false);equal(f.logs.join(","),"stripe_create_rejected");});
Deno.test("Stripe timeout",async()=>{const f=fixture();const original=f.deps.fetch;f.deps.fetch=async(i,o)=>{if(String(i).endsWith("/v1/account"))return original(i,o);throw new DOMException("private","TimeoutError");};equal((await f.run()).status,504);equal(f.calls.includes("save"),false);});
Deno.test("save failure sanitised",async()=>{const f=fixture();f.store.save=async()=>{throw new Error("private DB detail");};const r=await f.run();equal(r.status,500);equal((await r.text()).includes("private"),false);});
Deno.test("concurrent same account recovered",async()=>{const f=fixture();f.store.save=async()=>{f.setSaved(account);throw new Error("duplicate");};equal((await f.run()).status,200);});
Deno.test("concurrent different account rejected",async()=>{const f=fixture();f.store.save=async()=>{f.setSaved({...account,stripe_account_id:"acct_different"});throw new Error("duplicate");};equal((await f.run()).status,500);});

Deno.test("swapped Supabase keys rejected before authentication",async()=>{const f=fixture();f.env.SUPABASE_PUBLISHABLE_KEYS=JSON.stringify({default:"sb_secret_fixture"});f.env.SUPABASE_SECRET_KEYS=JSON.stringify({default:"sb_publishable_fixture"});equal((await f.run()).status,500);equal(f.calls.length,0);});


// Operator-enabled sandbox replacement is a distinct, stable operation.
function recoveryFixture() {
  const f=fixture();
  f.env.STRIPE_SANDBOX_ACCOUNT_REPLACEMENT="studio-a-generation-2";
  f.env.EXPECTED_STRIPE_ACCOUNT_ID="acct_1UiPnZKFIyQ1HDoE";
  const original=f.deps.fetch;
  f.deps.fetch=async(i,o)=>String(i).endsWith("/v1/account")
    ?Response.json({id:f.env.EXPECTED_STRIPE_ACCOUNT_ID}):original(i,o);
  const replacement={photographer_id:"c1175fd3-31cf-406e-9bf1-ac66d7c2fbcc",
    user_id:"406e9fef-99c7-499f-a31c-a53e05e1865c",
    email:"lensflow.photographer1@lensflow.com",business_name:"LensFlow Test Studio A"};
  f.deps.authenticate=async()=>replacement.user_id;
  f.store.photographer=async()=>replacement;
  return {f,replacement};
}
Deno.test("sandbox replacement key stable across uncertain persistence retries",async()=>{
  const {f,replacement}=recoveryFixture();
  f.store.save=async()=>{throw new Error("temporary failure");};
  for(let n=0;n<2;n++){
    equal((await f.run()).status,500);
    equal(f.getKey(),"lensflow-photographer-"+replacement.photographer_id+"-generation-2");
  }
});
Deno.test("sandbox replacement only applies to exact fixture",async()=>{
  const {f}=recoveryFixture();
  f.deps.authenticate=async()=>photographer.user_id;
  f.store.photographer=async()=>photographer;
  equal((await f.run()).status,201);
  equal(f.getKey(),"lensflow-photographer-"+photographer.photographer_id);
});
Deno.test("sandbox replacement rejects changed fixture email",async()=>{
  const {f,replacement}=recoveryFixture();
  f.store.photographer=async()=>({...replacement,email:"different@example.test"});
  equal((await f.run()).status,409);
  equal(f.calls.includes("stripe"),false);
});
Deno.test("sandbox replacement rejects invalid operator setting",async()=>{
  const {f}=recoveryFixture();
  f.env.STRIPE_SANDBOX_ACCOUNT_REPLACEMENT="arbitrary";
  equal((await f.run()).status,500);
  equal(f.calls.includes("stripe"),false);
});
Deno.test("sandbox replacement preserves existing association",async()=>{
  const {f}=recoveryFixture();
  f.setSaved(account);
  equal((await f.run()).status,200);
  equal(f.calls.includes("stripe"),false);
});
Deno.test("Stripe idempotency conflict is logged safely and never auto-rotated",async()=>{
  const f=fixture();
  const original=f.deps.fetch;
  let attempts=0;
  f.deps.fetch=async(i,o)=>{
    if(String(i).endsWith("/v1/account"))return original(i,o);
    attempts++;
    return Response.json({error:{code:"idempotency_error",message:"private details"}},{status:409});
  };
  const r=await f.run();
  equal(r.status,502);
  equal(attempts,1);
  equal(f.logs.join(","),"stripe_create_idempotency_conflict");
  equal((await r.text()).includes("private"),false);
  equal(f.calls.includes("save"),false);
});
