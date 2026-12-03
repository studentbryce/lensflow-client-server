import { requireTestMode, requireStripeTestKey, requireWebhookSigningSecret } from "./stripeMode.ts";
import type { StripeMode } from "./stripeMode.ts";

export type EnvReader = (name: string) => string | undefined;
export type AppEnvironment = "development" | "staging";
export interface BrowserConfig {
  readonly appEnv: AppEnvironment;
  readonly appBaseUrl: string;
  readonly allowedOrigins: readonly string[];
}
export interface StripeConfig {
  readonly stripeMode: StripeMode;
  readonly stripeSecretKey: string;
}
const readRuntimeEnv: EnvReader = (name) => Deno.env.get(name);

function required(read: EnvReader, name: string): string {
  const value = read(name);
  if (!value || value !== value.trim()) throw new Error(name + " is missing or invalid.");
  return value;
}

// Accept canonical origins only; no path, query, credentials, wildcard or fragment.
function validateOrigin(raw: string, appEnv: AppEnvironment): string {
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error("Invalid application origin."); }
  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (raw !== url.origin || url.username || url.password ||
      !(url.protocol === "https:" || (appEnv === "development" && loopback && url.protocol === "http:"))) {
    throw new Error("Invalid application origin.");
  }
  // Development is deliberately confined to local browsers. Staging is HTTPS only.
  if ((appEnv === "development" && !loopback) || (appEnv === "staging" && loopback)) {
    throw new Error("Origin does not match APP_ENV.");
  }
  if (url.hostname === "lensflow-project.vercel.app" ||
      url.hostname === "lensflow-lac.vercel.app") {
    throw new Error("V1 application origins are prohibited.");
  }
  return url.origin;
}

export function loadBrowserConfig(read: EnvReader = readRuntimeEnv): BrowserConfig {
  const appEnv = required(read, "APP_ENV");
  if (appEnv !== "development" && appEnv !== "staging") throw new Error("Unsupported APP_ENV.");
  const appBaseUrl = validateOrigin(required(read, "APP_BASE_URL"), appEnv);
  const allowedOrigins = required(read, "ALLOWED_ORIGINS").split(",").map(v => validateOrigin(v.trim(), appEnv));
  if (new Set(allowedOrigins).size !== allowedOrigins.length || !allowedOrigins.includes(appBaseUrl)) {
    throw new Error("ALLOWED_ORIGINS must be unique and include APP_BASE_URL.");
  }
  return Object.freeze({ appEnv, appBaseUrl, allowedOrigins: Object.freeze(allowedOrigins) });
}

export function loadStripeConfig(read: EnvReader = readRuntimeEnv): StripeConfig {
  return Object.freeze({
    stripeMode: requireTestMode(read("STRIPE_MODE")),
    stripeSecretKey: requireStripeTestKey(read("STRIPE_SECRET_KEY")),
  });
}

export function loadWebhookConfig(read: EnvReader = readRuntimeEnv) {
  return Object.freeze({
    ...loadStripeConfig(read),
    webhookSigningSecret: requireWebhookSigningSecret(read("STRIPE_WEBHOOK_SIGNING_SECRET")),
  });
}

// Call before constructing privileged Supabase clients. Explicit target required.
export function requireSupabaseTarget(read: EnvReader = readRuntimeEnv): string {
  const expected = required(read, "EXPECTED_SUPABASE_PROJECT_REF");
  if (!/^[a-z0-9]{20}$/.test(expected) || expected === "ewlapshtppspvwbvbcfq") {
    throw new Error("Invalid V2 Supabase project reference.");
  }
  const url = required(read, "SUPABASE_URL");
  if (url !== "https://" + expected + ".supabase.co") {
    throw new Error("Supabase target does not match expected project.");
  }
  return url;
}

// Path is application-owned, not an arbitrary user-supplied redirect.
// Preserve Stripe's literal {CHECKOUT_SESSION_ID} placeholder in query strings.
export function buildAppUrl(config: BrowserConfig, path: string, origin?: string): string {
  const base = origin ?? config.appBaseUrl;
  if (!config.allowedOrigins.includes(base)) throw new Error("Redirect origin not allowed.");
  if (!path.startsWith("/") || path.startsWith("//") || /[\\\u0000-\u0020\u007f]/.test(path)) {
    throw new Error("Invalid application redirect path.");
  }
  const url = new URL(path, base);
  if (url.origin !== base) throw new Error("Redirect origin not allowed.");
  return base + path;
}
