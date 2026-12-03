# LensFlow V2.0 — Development baseline closeout

**Date:** 3 December 2026 (NZDT)  
**Decision:** Essential development baseline complete; proceed to V2.1. **Not approved for production or live payments.**  
**Branch:** develop/v2  
**Implementation evidence HEAD before closeout:** 8b3e2b00820cdc93a904b9286529690376ce7170  
**Preserved V1 main:** e287fe2d5b98e647f36e180cd8949579bbddff21 (independently checked at closeout)

## 1. Delivered baseline

- Isolated hosted LensFlow_V2 database/Auth/Storage and dedicated Stripe sandbox; React and Express verified locally against V2. No new V2 commercial Vercel deployment is claimed.
- Four reviewed schema/identity/Storage migrations recovered 24 application tables with RLS, 75 application policies, four Storage buckets and 16 Storage policies. Four synthetic Auth identities and original 76 application rows established.
- Modern publishable/secret-key handling, strict project and sandbox guards, configured CORS, user JWT verification for browser functions and signature verification for webhook.
- Cross-tenant authorization, selected negative writes, public publication lifecycle and essential private Storage smoke verification completed.
- Five deployed V2 Edge Functions exercised in one successful end-to-end sandbox payment, including connected account onboarding, capability synchronisation, Checkout and webhook settlement.

## 2. Historical evidence (not one fresh regression run)

| Suite | Passing checks/scenarios |
|---|---:|
| Application automated tests | 556 |
| Edge Function automated tests | 490 |
| Photographer RLS | 106 |
| Client RLS | 116 |
| Express read authorization | 214 |
| Transactional identity/write denials | 66 |
| Express negative writes | 60 |
| Transactional publication | 161 |
| Anonymous Data API | 47 |
| Public Express | 42 |
| Essential private Storage grouped scenarios | 14 |
| **Historical total** | **1,872** |

Additional 445 repeated executions across five publication phases are tracked separately. Eight confirmed weakness probes across four RLS findings are excluded from the passing total. Before later deliberate fixture changes, independently verified 25/25 table fingerprints after publication and Storage cleanup (profile updated_at excluded). Latest two Stripe fixes add 12 regression tests; execution results were not supplied, so they are not included in the passing count. Fresh consolidated lint, build and dependency/secret scan evidence is outstanding. Evidence: [authorization audit](../test-accounts/RLS_SECURITY_AUDIT.md), [test account guide](../test-accounts/README.md), [historical fingerprint baseline](../test-accounts/PUBLIC_LIFECYCLE_BASELINE.md).

## 3. EF.08–10 — hosted payment verification

All five functions ACTIVE at closeout; gateway JWT verification true for four browser-facing functions, false for stripe-webhook. Live metadata versions: create-stripe-account v5, create-stripe-onboarding-link v4, sync-stripe-account-status v4, create-checkout-session v5, stripe-webhook v4. These are deployment metadata, not a byte-for-byte comparison of deployed source with Git.

Stripe destination configured by operator in the V2 sandbox: connected accounts, snapshot, checkout.session.completed and checkout.session.expired, event API version 2026-08-26.dahlia; outgoing Stripe calls pinned to 2026-07-29.dahlia. Signing secret configured privately. Successful completed event demonstrated compatibility for this case only.

| Verification | Result |
|---|---|
| Synthetic Studio A | Connected account created and onboarding completed; charges enabled, details submitted, payouts not enabled at last status inspection |
| Invoice V2-SEED-A-002 | NZD 180.00, sent to paid |
| Existing pending payment | Reused; successful, matching amount and currency, Checkout and PaymentIntent identifiers recorded |
| Settlement | 3 Dec 2026 23:35:09 NZDT; webhook POST HTTP 200 at 23:35:14 NZDT |
| Duplicate check | Exactly one payment for the tested invoice, one successful, zero pending |

Database settlement and webhook invocation independently inspected. Stripe connected-account payment retrieval through the connector was unavailable; no claim of independent Stripe ledger reconciliation. Operator confirmed Checkout success and the actual response route /g/pay/cs_test_... . No live funds involved. Expired sessions, webhook replay, refund/dispute handling, payout completion and negative gateway tests against deployed functions remain outside this reduced-scope run.

## 4. Integration corrections and follow-up

| Issue | Resolution / evidence | Follow-up |
|---|---|---|
| Photographer fixture emails | Existing Auth IDs/passwords and business relationships retained; guarded admin utility executed successfully by operator; current photographer emails use lensflow.com, clients remain example.com | Synthetic addresses are not verified real mailboxes |
| Stripe 409 idempotency_error after deleting account and changing email | Operator supplied exact Stripe error; controlled stable generation-2 key for exact Studio A fixture and development sandbox; commits 280d407, ea91463; replacement saved and used successfully | Temporary STRIPE_SANDBOX_ACCOUNT_REPLACEMENT setting removal instructed, not independently verified; remove recovery-only code during V2.5; design durable provisioning/connection generations and reconciliation |
| Checkout blocked with pending reconciliation | Exact /c/pay/ assumption rejected actual /g/pay/ route. Trusted Stripe HTTPS origin and session/payment checks retained, flexible non-root route and safe diagnostics added; commits 3da3f26, c35689b, 8b3e2b0; original session reused successfully | Review allowed routes against provider contract in V2.5; run six added tests; retain protection against redirect abuse |
| Earlier lifecycle runner native URL collision | Fixed commit 688acc3; full five-phase run subsequently passed | No further action |

## 5. Closeout fixture state and safe reuse

Independent aggregate inspection: four Auth users, all four trusted synthetic fixtures; zero published studios, zero media rows, zero Storage objects; one connected account; three payment rows, zero pending; three paid invoices. The original pre-payment seed is intentionally no longer an exact match. Email updates and the successful payment are deliberate changes, not cleanup failures. Do not run the original seed or lifecycle/Storage suites blindly: original fixture expectations and saved fingerprints predate this payment. Re-establish a reviewed test dataset or adapt fixture expectations before those suites are reused. Do not erase financial evidence merely to restore a test baseline.

## 6. Release gates and next work

All 11 findings in the RLS audit remain open; eight previously reproduced probes remain separate from passing checks. This milestone verifies a development baseline, not remediation or a production security certification. Keep V1 isolated and all payment operations in sandbox. Before production, resolve identity provisioning and direct-write bypasses, financial atomicity and reconciliation, public/private media and privacy controls, subscription quotas, operational security, repository access/secret history and dependency checks, CI/build, legal/compliance, and comprehensive acceptance tests.

| Milestone | Scope |
|---|---|
| V2.1 — next | Trusted identity provisioning, account lifecycle, role integrity, registration/recovery and sensitive-operation protections |
| V2.2 | Subscription entitlements and transactional quotas |
| V2.3 | Cloudflare R2 media migration, upload/access controls, cleanup |
| V2.4 | Transactional finance, deposits, partial/manual payments and ledger |
| V2.5 | Connect provisioning/replacement, Checkout/webhook reconciliation, refunds/disputes |
| V2.6 | Stripe Billing and verified subscription lifecycle |
| V2.7 | Remaining API/database security and privacy |
| V2.8 | Performance and scalability |
| V2.9 | Operational readiness, hosting, recovery and compliance |
| V2.10 | Comprehensive regression/security/acceptance tests, pilot and release gate |

Testing approach: focused unit/integration tests and relevant regressions alongside each implementation. Defer exhaustive system-wide tests of components scheduled for replacement until their new architecture is in place. Critical production blockers remain prerequisites, not optional future enhancements. No production release tag or deployment is authorized by this document.
