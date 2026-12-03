export interface Invoice {
  invoice_id: string; client_id: string; photographer_id: string;
  invoice_number: string; total_amount: number | string; status: string;
}
export interface Payment {
  payment_id: string; invoice_id: string; client_id: string; amount: number | string;
  currency: string; status: string; stripe_account_id: string | null;
  stripe_checkout_session_id: string | null; created_at: string;
}
export function isUuid(v: unknown): v is string {
  return typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
}
export function toMinorUnits(value: unknown): number {
  if (typeof value !== "number" && typeof value !== "string") throw new Error("Invalid amount.");
  const raw = String(value).trim();
  if (raw.length > 40 || !/^\d+(\.\d+)?$/.test(raw)) throw new Error("Invalid amount.");
  const [whole, fraction = ""] = raw.split(".");
  if (/[1-9]/.test(fraction.slice(2))) throw new Error("Invalid precision.");
  const cents = BigInt(whole) * 100n + BigInt((fraction + "00").slice(0,2));
  if (cents <= 0n || cents > 99999999n) throw new Error("Invalid range.");
  return Number(cents);
}
export function accountId(v: unknown): v is string {
  return typeof v === "string" && /^acct_[A-Za-z0-9]+$/.test(v);
}
export function sessionId(v: unknown): v is string {
  return typeof v === "string" && /^cs_test_[A-Za-z0-9]+$/.test(v);
}
export function trustedCheckoutUrl(v: unknown, id: string): v is string {
  if (typeof v !== "string" || !sessionId(id) || /[\\\u0000-\u0020\u007f]/.test(v)) return false;
  try {
    const u = new URL(v);
    // The URL is supplied by the authenticated Stripe API, never by the browser.
    // Session identity and invoice metadata are independently checked in validateSession.
    // Do not assume a fixed Checkout route or require a session ID in an opaque route.
    // If a route does expose a session ID, it must match the validated session.
    const segments = u.pathname.split("/");
    const exposedIds = segments.filter(part => /^cs_(test|live)_/.test(part));
    return u.origin === "https://checkout.stripe.com" && !u.username && !u.password &&
      u.pathname !== "/" && exposedIds.every(part => part === id);
  } catch { return false; }
}
export function paymentMatches(p: Payment, i: Invoice, account: string, cents: number): boolean {
  try {
    return isUuid(p.payment_id) && p.invoice_id === i.invoice_id && p.client_id === i.client_id &&
      p.status === "pending" && p.stripe_account_id === account && p.currency === "NZD" &&
      toMinorUnits(p.amount) === cents &&
      (p.stripe_checkout_session_id === null || sessionId(p.stripe_checkout_session_id));
  } catch { return false; }
}
export function canRetryUnresolved(created: string, now: number): boolean {
  const age = now - Date.parse(created);
  return Number.isFinite(age) && age >= 0 && age < 23 * 60 * 60 * 1000;
}
export interface Session {
  id: string; status: "open" | "expired" | "complete"; payment_status: string;
  url: unknown; expires_at: number;
}
export function validateSession(value: unknown, p: Payment, i: Invoice, cents: number): Session | null {
  if (!value || typeof value !== "object") return null;
  const s = value as Record<string, unknown>;
  const m = s.metadata as Record<string, unknown> | null | undefined;
  if (!sessionId(s.id) || (p.stripe_checkout_session_id !== null && s.id !== p.stripe_checkout_session_id) ||
      s.object !== "checkout.session" || s.livemode !== false || s.mode !== "payment" ||
      s.currency !== "nzd" || s.amount_total !== cents || s.client_reference_id !== i.invoice_id ||
      !m || m.payment_id !== p.payment_id || m.invoice_id !== i.invoice_id ||
      m.client_id !== i.client_id || m.photographer_id !== i.photographer_id ||
      !(s.status === "open" || s.status === "expired" || s.status === "complete") ||
      typeof s.payment_status !== "string" || typeof s.expires_at !== "number" ||
      !Number.isSafeInteger(s.expires_at)) return null;
  return {id:s.id,status:s.status,payment_status:s.payment_status,url:s.url,expires_at:s.expires_at};
}
export function openSession(s: Session, now: number): s is Session & {url:string} {
  return s.status === "open" && s.payment_status === "unpaid" && s.expires_at * 1000 > now &&
    trustedCheckoutUrl(s.url,s.id);
}

/** Fixed diagnostic categories; never include a Checkout URL or customer data. */
export function checkoutUnavailableReason(s: Session, now: number): string {
  if (s.status !== "open") return "checkout_session_not_open";
  if (s.payment_status !== "unpaid") return "checkout_session_not_unpaid";
  if (s.expires_at * 1000 <= now) return "checkout_session_past_expiry";
  if (!trustedCheckoutUrl(s.url,s.id)) return "checkout_session_url_rejected";
  return "checkout_session_reusable";
}
