import { loadSupabaseKeys } from "../_shared/supabaseKeys.ts";
import { buildAppUrl, loadBrowserConfig, loadStripeConfig, requireSupabaseTarget } from "../_shared/config.ts";
import type { EnvReader } from "../_shared/config.ts";
import { checkBrowserRequest, getCorsHeaders, jsonResponse } from "../_shared/cors.ts";

export interface Store {
  role(userId: string): Promise<string | null>;
  photographer(userId: string): Promise<{ photographer_id: string; user_id: string } | null>;
  account(photographerId: string): Promise<string | null>;
}
export interface Dependencies {
  env: EnvReader;
  authenticate(url: string, key: string, token: string): Promise<string | null>;
  store(url: string, key: string): Store;
  fetch: typeof fetch;
  log(code: string): void;
}
function required(env: EnvReader, name: string): string {
  const value = env(name);
  if (!value || value !== value.trim()) throw new Error("Invalid configuration.");
  return value;
}
function accountId(value: unknown): value is string {
  return typeof value === "string" && /^acct_[A-Za-z0-9]+$/.test(value);
}
export function isTrustedOnboardingUrl(value: unknown): value is string {
  if (typeof value !== "string" || /[\\\u0000-\u0020\u007f]/.test(value)) return false;
  try {
    const url = new URL(value);
    return url.origin === "https://connect.stripe.com" &&
      !url.username && !url.password && !url.hash &&
      url.pathname.startsWith("/setup/") && url.pathname.length > "/setup/".length;
  } catch { return false; }
}

export function createHandler(deps: Dependencies) {
  return async (req: Request): Promise<Response> => {
    let headers: Record<string, string> = { Vary: "Origin" };
    const reply = (body: unknown, status: number) => jsonResponse(body, status, headers);
    try {
      const browser = loadBrowserConfig(deps.env);
      const origin = req.headers.get("Origin");
      headers = getCorsHeaders(browser, origin);
      const rejected = checkBrowserRequest(req, browser);
      if (rejected) return rejected;
      const url = requireSupabaseTarget(deps.env);
      const { stripeSecretKey } = loadStripeConfig(deps.env);
      const { publishableKey: anon, secretKey: admin } = loadSupabaseKeys(deps.env);
      const expected = required(deps.env, "EXPECTED_STRIPE_ACCOUNT_ID");
      if (!accountId(expected) || anon === admin) throw new Error("Invalid configuration.");
      const token = /^Bearer ([^\s,]+)$/i.exec(req.headers.get("Authorization") ?? "")?.[1];
      if (!token) return reply({ error: "Authentication required." }, 401);
      const userId = await deps.authenticate(url, anon, token);
      if (!userId) return reply({ error: "Invalid or expired session." }, 401);
      const store = deps.store(url, admin);
      if (await store.role(userId) !== "photographer") return reply({ error: "Only photographer accounts can connect Stripe." }, 403);
      const photographer = await store.photographer(userId);
      if (!photographer || photographer.user_id !== userId) return reply({ error: "Only photographer accounts can connect Stripe." }, 403);
      const account = await store.account(photographer.photographer_id);
      if (!account) return reply({ error: "Create your Stripe account before starting onboarding." }, 400);
      if (!accountId(account) || account === expected) throw new Error("Invalid stored connected account.");
      const stripeHeaders = { Authorization: "Bearer " + stripeSecretKey };
      try {
        const platform = await deps.fetch("https://api.stripe.com/v1/account", {
          headers: stripeHeaders, signal: AbortSignal.timeout(10000), redirect: "error",
        });
        if (!platform.ok || (await platform.json())?.id !== expected) {
          deps.log("stripe_platform_mismatch");
          return reply({ error: "Payment environment configuration error." }, 503);
        }
      } catch {
        deps.log("stripe_platform_check_failed");
        return reply({ error: "Could not verify payment environment." }, 503);
      }
      // The caller cannot supply an account ID or redirect URL. Both URLs are fixed
      // application routes on the exact origin already validated above.
      const returnUrl = buildAppUrl(browser, "/photographer/settings?tab=payments&stripe=return", origin ?? undefined);
      const refreshUrl = buildAppUrl(browser, "/photographer/settings?tab=payments&stripe=refresh", origin ?? undefined);
      try {
        const response = await deps.fetch("https://api.stripe.com/v2/core/account_links", {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
          headers: { ...stripeHeaders, "Content-Type": "application/json", "Stripe-Version": "2026-07-29.dahlia" },
          body: JSON.stringify({
            account,
            use_case: { type: "account_onboarding", account_onboarding: {
              configurations: ["merchant"], return_url: returnUrl, refresh_url: refreshUrl,
            } },
          }),
        });
        if (!response.ok) {
          deps.log("stripe_onboarding_rejected");
          return reply({ error: "Could not start Stripe onboarding." }, 502);
        }
        const data = await response.json();
        if (!isTrustedOnboardingUrl(data?.url) || data.livemode === true ||
            (data.account !== undefined && data.account !== account)) {
          deps.log("stripe_invalid_onboarding_response");
          return reply({ error: "Stripe returned an invalid onboarding response." }, 502);
        }
        // Single-use link: never persist, log, cache or reuse it.
        return reply({ success: true, url: data.url }, 200);
      } catch (error) {
        const timeout = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
        deps.log(timeout ? "stripe_onboarding_timeout" : "stripe_onboarding_failed");
        return reply({ error: "Could not start Stripe onboarding." }, timeout ? 504 : 502);
      }
    } catch {
      deps.log("stripe_onboarding_request_failed");
      return reply({ error: "Server configuration or request processing error." }, 500);
    }
  };
}
