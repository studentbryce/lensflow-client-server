import { loadSupabaseKeys } from "../_shared/supabaseKeys.ts";
import { loadBrowserConfig, loadStripeConfig, requireSupabaseTarget } from "../_shared/config.ts";
import type { EnvReader } from "../_shared/config.ts";
import { checkBrowserRequest, getCorsHeaders, jsonResponse } from "../_shared/cors.ts";

export interface Account {
  stripe_account_id: string;
  charges_enabled: boolean;
  payouts_enabled: boolean;
  details_submitted: boolean;
}
export interface Photographer {
  photographer_id: string;
  user_id: string;
  business_name: string;
  email: string;
}
export interface Store {
  role(userId: string): Promise<string | null>;
  photographer(userId: string): Promise<Photographer | null>;
  existing(photographerId: string): Promise<Account | null>;
  save(photographerId: string, account: Account): Promise<Account>;
}
export interface Dependencies {
  env: EnvReader;
  authenticate(url: string, key: string, token: string): Promise<string | null>;
  store(url: string, key: string): Store;
  fetch: typeof fetch;
  log: (code: string) => void;
}
function required(env: EnvReader, key: string): string {
  const value = env(key);
  if (!value || value.trim() !== value) throw new Error("Invalid configuration.");
  return value;
}
function accountId(value: unknown): value is string {
  return typeof value === "string" && /^acct_[A-Za-z0-9]+$/.test(value);
}
function publicAccount(a: Account): Account {
  return { stripe_account_id: a.stripe_account_id, charges_enabled: a.charges_enabled,
    payouts_enabled: a.payouts_enabled, details_submitted: a.details_submitted };
}
export function createHandler(deps: Dependencies) {
  return async (req: Request): Promise<Response> => {
    let headers: Record<string, string> = { Vary: "Origin" };
    const reply = (body: unknown, status: number) => jsonResponse(body, status, headers);
    try {
      const browser = loadBrowserConfig(deps.env);
      headers = getCorsHeaders(browser, req.headers.get("Origin"));
      const rejected = checkBrowserRequest(req, browser);
      if (rejected) return rejected;
      const url = requireSupabaseTarget(deps.env);
      const { stripeSecretKey } = loadStripeConfig(deps.env);
      const { publishableKey: anon, secretKey: admin } = loadSupabaseKeys(deps.env);
      const expectedStripe = required(deps.env, "EXPECTED_STRIPE_ACCOUNT_ID");
      if (!accountId(expectedStripe) || anon === admin) throw new Error("Invalid configuration.");
      const token = /^Bearer ([^\s,]+)$/i.exec(req.headers.get("Authorization") ?? "")?.[1];
      if (!token) return reply({ error: "Authentication required." }, 401);
      const userId = await deps.authenticate(url, anon, token);
      if (!userId) return reply({ error: "Invalid or expired session." }, 401);
      const store = deps.store(url, admin);
      if (await store.role(userId) !== "photographer") {
        return reply({ error: "Only photographer accounts can connect Stripe." }, 403);
      }
      const photographer = await store.photographer(userId);
      if (!photographer || photographer.user_id !== userId) {
        return reply({ error: "Only photographer accounts can connect Stripe." }, 403);
      }
      const existing = await store.existing(photographer.photographer_id);
      if (existing) {
        if (!accountId(existing.stripe_account_id)) throw new Error("Invalid stored account.");
        return reply({ already_exists: true, ...publicAccount(existing) }, 200);
      }
      // A test-key prefix does not identify the sandbox. Verify its platform account
      // with a read-only API call before any Stripe mutation.
      const stripeHeaders = { Authorization: "Bearer " + stripeSecretKey };
      try {
        const platform = await deps.fetch("https://api.stripe.com/v1/account", {
          headers: stripeHeaders, signal: AbortSignal.timeout(10000), redirect: "error",
        });
        if (!platform.ok || (await platform.json()).id !== expectedStripe) {
          deps.log("stripe_platform_mismatch");
          return reply({ error: "Payment environment configuration error." }, 503);
        }
      } catch {
        deps.log("stripe_platform_check_failed");
        return reply({ error: "Could not verify payment environment." }, 503);
      }
      // Temporary operator-controlled V2 sandbox recovery. Never rotate on an API error,
      // timeout, changed email or browser request. Keep the replacement key stable on retries.
      const recovery = deps.env("STRIPE_SANDBOX_ACCOUNT_REPLACEMENT");
      if (recovery !== undefined && (
        recovery !== "studio-a-generation-2" || browser.appEnv !== "development" ||
        url !== "https://dlkgkjhshybzhydfarhg.supabase.co" ||
        expectedStripe !== "acct_1UiPnZKFIyQ1HDoE"
      )) throw new Error("Invalid sandbox recovery configuration.");
      const replacing = recovery === "studio-a-generation-2" &&
        photographer.photographer_id === "c1175fd3-31cf-406e-9bf1-ac66d7c2fbcc" &&
        photographer.user_id === "406e9fef-99c7-499f-a31c-a53e05e1865c";
      if (replacing && (photographer.email !== "lensflow.photographer1@lensflow.com" ||
        photographer.business_name !== "LensFlow Test Studio A")) {
        return reply({ error: "Sandbox recovery fixture does not match." }, 409);
      }
      const idempotencyKey = "lensflow-photographer-" + photographer.photographer_id +
        (replacing ? "-generation-2" : "");
      let stripeId: string;
      try {
        const response = await deps.fetch("https://api.stripe.com/v2/core/accounts", {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
          headers: { ...stripeHeaders, "Content-Type": "application/json",
            "Stripe-Version": "2026-07-29.dahlia",
            "Idempotency-Key": idempotencyKey },
          body: JSON.stringify({
            contact_email: photographer.email,
            display_name: photographer.business_name,
            identity: { country: "nz" },
            configuration: { merchant: { capabilities: { card_payments: { requested: true } } } },
            defaults: { currency: "nzd", locales: ["en-NZ"],
              responsibilities: { fees_collector: "stripe", losses_collector: "stripe" } },
            dashboard: "full",
            include: ["configuration.merchant", "identity", "defaults", "requirements"],
          }),
        });
        if (!response.ok) {
          // Only log a fixed allowlisted diagnostic; never raw Stripe response content.
          const failure = await response.json().catch(() => null);
          deps.log(response.status === 409 && failure?.error?.code === "idempotency_error"
            ? "stripe_create_idempotency_conflict" : "stripe_create_rejected");
          return reply({ error: "Stripe account creation failed." }, 502);
        }
        const data = await response.json();
        if (!accountId(data?.id) || data.livemode !== false) {
          deps.log("stripe_invalid_account_response");
          return reply({ error: "Stripe returned an invalid account response." }, 502);
        }
        stripeId = data.id;
      } catch (error) {
        const timeout = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
        deps.log(timeout ? "stripe_create_timeout" : "stripe_create_failed");
        return reply({ error: "Could not confirm Stripe account creation." }, timeout ? 504 : 502);
      }
      const account: Account = { stripe_account_id: stripeId, charges_enabled: false,
        payouts_enabled: false, details_submitted: false };
      try {
        const saved = await store.save(photographer.photographer_id, account);
        if (saved.stripe_account_id !== stripeId) throw new Error("Account mismatch.");
        return reply({ success: true, already_exists: false, ...publicAccount(saved) }, 201);
      } catch {
        // A concurrent request may already have saved the same Stripe account.
        // Never overwrite or accept a different account ID.
        try {
          const saved = await store.existing(photographer.photographer_id);
          if (saved?.stripe_account_id === stripeId) {
            return reply({ already_exists: true, ...publicAccount(saved) }, 200);
          }
        } catch { /* report generic persistence failure below */ }
        deps.log("stripe_account_persistence_failed");
        return reply({ error: "Stripe account was created but could not be saved." }, 500);
      }
    } catch {
      deps.log("create_stripe_account_failed");
      return reply({ error: "Server configuration or request processing error." }, 500);
    }
  };
}
