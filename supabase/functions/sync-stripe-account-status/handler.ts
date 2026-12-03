import { loadSupabaseKeys } from "../_shared/supabaseKeys.ts";
import { loadBrowserConfig, loadStripeConfig, requireSupabaseTarget } from "../_shared/config.ts";
import type { EnvReader } from "../_shared/config.ts";
import { checkBrowserRequest, getCorsHeaders, jsonResponse } from "../_shared/cors.ts";

export interface Status {
  charges_enabled: boolean;
  payouts_enabled: boolean;
  details_submitted: boolean;
}
export interface Connection {
  stripe_account_id: string;
  updated_at: string;
}
export interface Store {
  role(userId: string): Promise<string | null>;
  photographer(userId: string): Promise<{ photographer_id: string; user_id: string } | null>;
  account(photographerId: string): Promise<Connection | null>;
  save(photographerId: string, connection: Connection, status: Status): Promise<boolean>;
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
// Accounts v1 does not require a livemode field. Sandbox identity is established
// by the test key and platform verification, and an explicit live flag is rejected.
export function parseStatus(value: unknown, expectedId: string): Status | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (row.id !== expectedId || row.object !== "account" ||
      ("livemode" in row && row.livemode !== false) ||
      typeof row.charges_enabled !== "boolean" ||
      typeof row.payouts_enabled !== "boolean" ||
      typeof row.details_submitted !== "boolean") return null;
  return { charges_enabled: row.charges_enabled, payouts_enabled: row.payouts_enabled,
    details_submitted: row.details_submitted };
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
      if (await store.role(userId) !== "photographer") return reply({ error: "Only photographer accounts can synchronise Stripe." }, 403);
      const photographer = await store.photographer(userId);
      if (!photographer || photographer.user_id !== userId) return reply({ error: "Only photographer accounts can synchronise Stripe." }, 403);
      const connection = await store.account(photographer.photographer_id);
      if (!connection) return reply({ error: "No Stripe account is connected." }, 400);
      const account = connection.stripe_account_id;
      if (!accountId(account) || account === expected || !connection.updated_at) throw new Error("Invalid stored connected account.");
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
      // Stripe is the sole source of readiness flags. Ignore the request body.
      let status: Status;
      try {
        const response = await deps.fetch("https://api.stripe.com/v1/accounts/" + encodeURIComponent(account), {
          method: "GET", redirect: "error", signal: AbortSignal.timeout(15000),
          headers: { ...stripeHeaders, "Stripe-Version": "2026-07-29.dahlia" },
        });
        if (!response.ok) {
          deps.log("stripe_status_rejected");
          return reply({ error: "Could not retrieve Stripe account status." }, 502);
        }
        const parsed = parseStatus(await response.json(), account);
        if (!parsed) {
          deps.log("stripe_invalid_status_response");
          return reply({ error: "Stripe returned an unexpected account status." }, 502);
        }
        status = parsed;
      } catch (error) {
        const timeout = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
        deps.log(timeout ? "stripe_status_timeout" : "stripe_status_failed");
        return reply({ error: "Could not retrieve Stripe account status." }, timeout ? 504 : 502);
      }
      // Optimistic update: avoid overwriting a concurrent update or replacement.
      try {
        if (!await store.save(photographer.photographer_id, connection, status)) {
          deps.log("stripe_status_conflict");
          return reply({ error: "Stripe connection changed. Please synchronise again." }, 409);
        }
      } catch {
        deps.log("stripe_status_save_failed");
        return reply({ error: "Stripe status was retrieved but could not be saved." }, 500);
      }
      return reply({ success: true, stripe_account_id: account, ...status }, 200);
    } catch {
      deps.log("stripe_status_request_failed");
      return reply({ error: "Server configuration or request processing error." }, 500);
    }
  };
}
