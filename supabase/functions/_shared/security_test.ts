import { buildAppUrl, loadBrowserConfig, loadStripeConfig, loadWebhookConfig, requireSupabaseTarget } from "./config.ts";
import { checkBrowserRequest, getCorsHeaders, jsonResponse } from "./cors.ts";
import { assertSandboxEvent } from "./stripeMode.ts";

const base = {
  APP_ENV: "development", APP_BASE_URL: "http://localhost:5173",
  ALLOWED_ORIGINS: "http://localhost:5173,http://127.0.0.1:5173",
  STRIPE_MODE: "test", STRIPE_SECRET_KEY: "sk_test_" + "fixture",
  STRIPE_WEBHOOK_SIGNING_SECRET: "whsec_" + "fixture",
  EXPECTED_SUPABASE_PROJECT_REF: "dlkgkjhshybzhydfarhg",
  SUPABASE_URL: "https://dlkgkjhshybzhydfarhg.supabase.co",
};
function env(overrides: Record<string, string | undefined> = {}) {
  const values: Record<string, string | undefined> = { ...base, ...overrides };
  return (name: string) => values[name];
}
function equal(actual: unknown, expected: unknown) {
  if (actual !== expected) throw new Error("Unexpected test result.");
}
function rejects(fn: () => unknown) {
  try { fn(); } catch { return; }
  throw new Error("Expected rejection.");
}
const config = loadBrowserConfig(env());
const request = (method: string, origin?: string, extra: Record<string, string> = {}) =>
  new Request("https://example.test/function", { method, headers: { ...(origin === undefined ? {} : { Origin: origin }), ...extra } });

Deno.test("valid development config", () => equal(config.appBaseUrl, base.APP_BASE_URL));
Deno.test("missing environment fails closed", () => rejects(() => loadBrowserConfig(env({ APP_ENV: undefined }))));
Deno.test("production unsupported", () => rejects(() => loadBrowserConfig(env({ APP_ENV: "production" }))));
Deno.test("base must be allowlisted", () => rejects(() => loadBrowserConfig(env({ ALLOWED_ORIGINS: "http://127.0.0.1:5173" }))));
Deno.test("duplicate origin rejected", () => rejects(() => loadBrowserConfig(env({ ALLOWED_ORIGINS: base.APP_BASE_URL + "," + base.APP_BASE_URL }))));
for (const bad of ["*", "null", "https://lensflow-project.vercel.app", "http://localhost:5173/path", "http://localhost:5173?x=1", "http://localhost:5173#x", "http://user@localhost:5173", "http://localhost.evil.test:5173", "https://external.example"]) {
  Deno.test("invalid development origin: " + bad, () => rejects(() => loadBrowserConfig(env({ ALLOWED_ORIGINS: base.ALLOWED_ORIGINS + "," + bad }))));
}
Deno.test("HTTPS staging accepted", () => equal(loadBrowserConfig(env({ APP_ENV: "staging", APP_BASE_URL: "https://v2.example.test", ALLOWED_ORIGINS: "https://v2.example.test" })).appEnv, "staging"));
Deno.test("staging loopback rejected", () => rejects(() => loadBrowserConfig(env({ APP_ENV: "staging" }))));
Deno.test("staging V1 rejected", () => rejects(() => loadBrowserConfig(env({ APP_ENV: "staging", APP_BASE_URL: "https://lensflow-lac.vercel.app", ALLOWED_ORIGINS: "https://lensflow-lac.vercel.app" }))));
Deno.test("trusted redirect", () => equal(buildAppUrl(config, "/client/invoices/123?session={CHECKOUT_SESSION_ID}"), base.APP_BASE_URL + "/client/invoices/123?session={CHECKOUT_SESSION_ID}"));
for (const path of ["https://evil.test", "//evil.test", "/\\evil.test", "/\n/evil.test", "relative"]) Deno.test("invalid redirect: " + JSON.stringify(path), () => rejects(() => buildAppUrl(config, path)));
Deno.test("untrusted origin cannot redirect", () => rejects(() => buildAppUrl(config, "/settings", "https://evil.test")));
Deno.test("allowed browser POST continues to auth", () => equal(checkBrowserRequest(request("POST", base.APP_BASE_URL), config), null));
for (const origin of [undefined, "null", "https://evil.test", "http://localhost:5174"]) Deno.test("origin denied: " + origin, () => { const response = checkBrowserRequest(request("POST", origin), config)!; equal(response.status, 403); equal(response.headers.get("Access-Control-Allow-Origin"), null); });
Deno.test("allowed preflight", () => equal(checkBrowserRequest(request("OPTIONS", base.APP_BASE_URL, { "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "Authorization, content-type" }), config)?.status, 204));
Deno.test("unknown preflight method rejected", () => equal(checkBrowserRequest(request("OPTIONS", base.APP_BASE_URL, { "Access-Control-Request-Method": "DELETE" }), config)?.status, 403));
Deno.test("unknown preflight header rejected", () => equal(checkBrowserRequest(request("OPTIONS", base.APP_BASE_URL, { "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "x-unknown" }), config)?.status, 403));
Deno.test("GET rejected", () => equal(checkBrowserRequest(request("GET", base.APP_BASE_URL), config)?.status, 405));
Deno.test("allowed origin reflected exactly", () => equal(getCorsHeaders(config, "http://127.0.0.1:5173")["Access-Control-Allow-Origin"], "http://127.0.0.1:5173"));
Deno.test("JSON response non-cacheable", () => equal(jsonResponse({}, 200).headers.get("Cache-Control"), "no-store"));
Deno.test("test credentials accepted", () => equal(loadStripeConfig(env()).stripeMode, "test"));
for (const key of [undefined, "sk_live_" + "fixture", "pk_test_" + "fixture", " sk_test_" + "fixture", "rk_test_" + "fixture"]) Deno.test("invalid Stripe credential rejected: " + String(key).slice(0, 8), () => rejects(() => loadStripeConfig(env({ STRIPE_SECRET_KEY: key }))));
Deno.test("live mode rejected", () => rejects(() => loadStripeConfig(env({ STRIPE_MODE: "live" }))));
Deno.test("missing mode rejected", () => rejects(() => loadStripeConfig(env({ STRIPE_MODE: undefined }))));
Deno.test("webhook secret required only for webhook", () => { loadStripeConfig(env({ STRIPE_WEBHOOK_SIGNING_SECRET: undefined })); rejects(() => loadWebhookConfig(env({ STRIPE_WEBHOOK_SIGNING_SECRET: undefined }))); });
Deno.test("sandbox event accepted", () => assertSandboxEvent({ livemode: false }));
for (const mode of [true, undefined, "false", 0, null]) Deno.test("invalid event mode rejected: " + mode, () => rejects(() => assertSandboxEvent({ livemode: mode })));
Deno.test("V2 Supabase target accepted", () => equal(requireSupabaseTarget(env()), base.SUPABASE_URL));
Deno.test("wrong Supabase target rejected", () => rejects(() => requireSupabaseTarget(env({ SUPABASE_URL: "https://ewlapshtppspvwbvbcfq.supabase.co" }))));
Deno.test("V1 ref explicitly rejected", () => rejects(() => requireSupabaseTarget(env({ EXPECTED_SUPABASE_PROJECT_REF: "ewlapshtppspvwbvbcfq", SUPABASE_URL: "https://ewlapshtppspvwbvbcfq.supabase.co" }))));
Deno.test("missing target rejected", () => rejects(() => requireSupabaseTarget(env({ EXPECTED_SUPABASE_PROJECT_REF: undefined }))));
