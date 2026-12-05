# V2.4 — Booking, invoicing and payment management

Status: V2.4.1 targeted source review started; implementation next. V2-only, sandbox payments only. Operator requested implementation-first progression after storage foundation closeout (194b31b). Avoid redundant synthetic/regression exercises; retain focused verification for changed financial behavior and production release gates.

## Initial source findings
- server/src/services/photographerInvoicesService.js: creation inserts invoice then items separately with compensating deletion on failure; update writes invoice, deletes items and inserts replacements in separate PostgREST requests. Relation/payment checks are also separate from mutations. These are not atomic. Payload accepts all existing status values, including paid; status endpoint permits direct paid transition without a corresponding payment record. Existing payment-presence checks are useful but not serialized with concurrent operations.
- src/pages/photographer/InvoiceDetails.jsx: Mark as paid calls status PATCH, rather than recording a payment. Existing UI should be replaced with explicit record-payment action and payment history.
- server/src/services/clientBookingCreateService.js: booking creation snapshots total_amount from service.price. Need inspect schema and actual service deposit behavior before deciding how to snapshot deposit requirements and payment schedule. Do not infer deposit is already collected.
- src/pages/photographer/BookingDetails.jsx: existing booking-to-invoice linkage and navigation can be retained; status/cancellation controls already consider linked invoice/gallery.
- supabase/functions/create-checkout-session/checkout.ts and stripe-webhook/reconciliation.ts: existing NZD sandbox payment validation checks full invoice amount and provider identities. Preserve the verified existing path while planning coordinated outstanding-balance support in V2.5. Do not introduce incompatible partial Stripe Checkout until provider settlement is updated.

## Implementation sequence
V2.4.1 inspect exact hosted invoice/payment schema, constraints, RLS, current payment rows, booking/deposit fields and provider settlement contract; settle compatibility and existing paid-without-payment policy before mutation.
V2.4.2 introduce transactional invoice create/edit/send/delete and authoritative balance/ledger operations, tenant and invoice locking, deterministic monetary precision, idempotency and safe status transitions. Preserve historical financial evidence; no synthetic payment backfill without evidence. Coordinate existing Stripe pending and settled records; prevent manual settlement conflicting with pending checkout.
V2.4.3 manual payments (bank transfer, cash, other agreed methods), recorded amount/date/reference, actor audit, idempotency, correction/reversal policy rather than destructive history edits.
V2.4.4 partial payments and outstanding balance; paid status derived from settled ledger, independent overdue flag or compatible presentation; no overpayment without explicit business policy.
V2.4.5 booking deposit snapshot and payment schedule linked to invoice; avoid duplicate charging, define confirmation/cancellation behavior with operator.
V2.4.6 photographer invoice/payment interface and history.
V2.4.7 client invoice/payment experience with consistent balances.
V2.4.8 financial summaries and focused acceptance. V2.5 coordinates Stripe Checkout, settlement, refunds/disputes and reconciliation. Comprehensive acceptance V2.10.

No financial changes made in this checkpoint. Proposed policy decisions require validation against actual schema and existing invoice/payment data; no production readiness asserted.
