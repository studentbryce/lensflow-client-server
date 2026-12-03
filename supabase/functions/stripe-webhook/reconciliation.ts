import { accountId, isUuid, toMinorUnits, validateSession } from "../create-checkout-session/checkout.ts";
import type { Invoice, Payment } from "../create-checkout-session/checkout.ts";

export interface StoredPayment extends Payment {
  stripe_payment_intent_id: string | null;
  stripe_charge_id: string | null;
  paid_at: string | null;
}
export interface Evidence { intent: string; charge: string }
export function record(v: unknown): Record<string,unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("Invalid object.");
  return v as Record<string,unknown>;
}
export function stripeId(v: unknown, prefix: "pi_" | "ch_"): string {
  const id = typeof v === "string" ? v : record(v).id;
  if (typeof id !== "string" || !id.startsWith(prefix) || !/^[A-Za-z0-9]+$/.test(id.slice(prefix.length))) throw new Error("Invalid Stripe identifier.");
  return id;
}
export function reconcileSession(raw: unknown, p: StoredPayment, i: Invoice, account: string) {
  if (!accountId(account) || p.stripe_account_id !== account || !isUuid(p.payment_id) ||
      !isUuid(i.invoice_id) || !isUuid(i.client_id) || !isUuid(i.photographer_id) ||
      p.invoice_id !== i.invoice_id || p.client_id !== i.client_id || p.currency !== "NZD" ||
      !p.stripe_checkout_session_id) throw new Error("Payment association mismatch.");
  const cents = toMinorUnits(i.total_amount);
  if (toMinorUnits(p.amount) !== cents) throw new Error("Payment amount mismatch.");
  const session = validateSession(raw,p,i,cents);
  if (!session) throw new Error("Invalid Checkout Session.");
  return {session,cents};
}
export function verifyIntent(raw: unknown, intent: string, cents: number, p: StoredPayment, i: Invoice): Evidence {
  const v = record(raw), m = record(v.metadata);
  if (v.id !== intent || v.object !== "payment_intent" || v.livemode !== false ||
      v.status !== "succeeded" || v.currency !== "nzd" || v.amount !== cents ||
      v.amount_received !== cents || m.payment_id !== p.payment_id ||
      m.invoice_id !== i.invoice_id || m.photographer_id !== i.photographer_id ||
      m.client_id !== i.client_id) throw new Error("PaymentIntent mismatch.");
  const charge = stripeId(v.latest_charge,"ch_");
  if ((p.stripe_payment_intent_id !== null && p.stripe_payment_intent_id !== intent) ||
      (p.stripe_charge_id !== null && p.stripe_charge_id !== charge)) throw new Error("Stored payment evidence conflicts.");
  return {intent,charge};
}
export function assertSettlement(p: StoredPayment, i: Invoice, evidence: Evidence) {
  if (p.status === "pending") {
    if (!["sent","overdue"].includes(i.status) || p.paid_at !== null) throw new Error("Invoice requires reconciliation.");
  } else if (p.status === "successful") {
    if (!["sent","overdue","paid"].includes(i.status) || !p.paid_at ||
        !Number.isFinite(Date.parse(p.paid_at)) || p.stripe_payment_intent_id !== evidence.intent ||
        p.stripe_charge_id !== evidence.charge) throw new Error("Existing settlement conflicts.");
  } else throw new Error("Payment requires reconciliation.");
}
