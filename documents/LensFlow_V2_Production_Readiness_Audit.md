# LensFlow V1 baseline audit and V2 production-readiness plan

**Audit date:** 3 December 2026  
**Status:** Targeted static baseline review completed; verification and remediation outstanding  
**Repository:** studentbryce/lensflow-client-server  
**Audited deployment source:** `31bbe1344b7e17e4f2af354e61f49b0a78322fb4` (main; both Vercel deployments reported this commit)  
**Scope:** V1 application, database, authentication, financial workflows, storage, deployment and dependency configuration; proposed V2 commercial architecture.

> This is a defensive engineering summary, not a penetration-test report or production security certification. The repository was public at audit time. This document deliberately omits secrets, customer records, project credentials, exploit procedures and detailed attack reproduction instructions. Restrict the live V1 demonstration and maintain sensitive remediation evidence in a private workspace. Do not treat this report as proof that V1 is safe for commercial operation.

## V2.0 status update — 3 December 2026

The original audit below is historical. The essential isolated V2 development baseline, recovery, authorization smoke tests and Stripe sandbox payment have now passed. See [V2.0 closeout](v2/V2_0_CLOSEOUT.md) for evidence, exceptions and updated fixture state. Proceed to V2.1; commercial release remains blocked. The original V2.0.2/V2.0.5 repository access/history scan, fresh consolidated lint/build, dependency scans and CI requirements remain outstanding rather than silently marked complete. All 11 RLS findings remain open. The roadmap order is retained; use focused tests during implementation and comprehensive verification before release.

## 1. Executive summary

LensFlow V1 provides an established React/Vite photography business management application, an Express REST API, Supabase PostgreSQL/Auth/Storage and Stripe Connect/Checkout in the academic sandbox. The existing implementation should be retained rather than rewritten. Its strengths include explicit request validation, user-scoped database access, RLS, composite ownership foreign keys, a booking overlap exclusion constraint, signed media delivery, payment signature verification and substantial automated tests.

V2 must close gaps between application validation and database enforcement, introduce atomic business transactions, protect sensitive account operations, and make external payment and storage operations recoverable. Commercial readiness additionally requires isolated environments, reliable subscription entitlement enforcement, Cloudflare R2 storage with quotas, deposits and partial payments, operational monitoring and documented recovery.

**Release decision:** Not ready for commercial launch. The immediate gates are environment isolation, identity integrity, repository security and recovery validation. No application remediation was performed during the audit.

### Evidence and priority conventions

- **Confirmed:** observed directly in inspected source or returned database/deployment metadata.
- **Design risk:** plausible failure or concurrency issue inferred from code; not reproduced against a live system.
- **Verify:** incomplete evidence or a required runtime/configuration check.
- **Feature:** agreed V2 capability; not an existing implementation.
- **P0:** foundation blocker; **P1:** required before commercial release; **P2:** planned hardening/scale work (promote to P1 when needed to meet release criteria).

Finding identifiers below consolidate the conversation audits by domain; related findings are grouped to avoid duplication. Priorities are engineering judgements, not CVSS scores. All remediation items remain open unless explicitly described as existing controls.

## 2. Baseline evidence

| Area | Recorded evidence |
|---|---|
| Frontend | React/Vite SPA, separate photographer/client portals; Express API requests plus remaining direct storage and Auth operations |
| API | Express, 21 registered route groups; user-scoped Supabase client for ordinary CRUD |
| Database | 24 public tables, RLS enabled on all 24 at inspection |
| Identity inventory | 11 Auth identities; 10 application profiles; one unconfirmed identity; one identity without a profile; zero missing role-specific records among existing profiles and zero detected role mismatches. The two exceptional counts were not proven to describe the same identity. |
| Storage | Four buckets: private client media and public website, portfolio and service media |
| Payments | Five active Stripe Edge Functions; retrieved deployed sources matched repository sources for all five |
| Deployments | Separate Vite and Express Vercel projects; both READY, production target, same audited commit; Node.js 24.x; reported iad1 region |
| Database region | Seoul (ap-northeast-2) at inspection |
| Advisors | 9 security warnings, no advisor errors; 44 performance findings at earlier inspection. Advisors do not replace security testing. |
| Repository | Public, default main; paginated inventory returned main only; no V2 branch at audit time |
| Historical testing | 464 backend + 27 frontend = 491 tests passed; separate 12 signer tests reported; ESLint zero errors/warnings and successful build. Historical results, not rerun during this audit. |
| Recovery | October 2026 recovery verification documented; complete consolidated fresh-project replay not yet validated |

Sources include the repository paths referenced throughout this report, read-only PostgreSQL catalog/aggregate queries, Supabase advisors and Edge Function metadata, Vercel project/deployment/environment metadata and GitHub combined status checks. No credential values or customer records are included. Deployment readiness is not equivalent to runtime health; project metadata also returned a live=false flag, whose meaning and actual reachability need verification.

## 3. Architecture and isolation

Current: browser → Vercel React frontend → Vercel Express API → Supabase; browser also uses Supabase Auth and certain Storage operations. Stripe Edge Functions handle Connect onboarding, Checkout and signed webhook processing.

Proposed environments:

| Resource | V1 | V2 development | Future commercial production |
|---|---|---|---|
| Git | main + immutable release tag | develop/v2 + feature/fix branches | reviewed release branch/tag |
| Vercel | Existing projects | Separate frontend and API projects | Separate production projects/configuration |
| Supabase | Existing LensFlow | Fresh LensFlow_V2 | Separate production database/Auth |
| Storage | Existing buckets | Isolated R2 test buckets after migration | Dedicated production R2 buckets |
| Stripe | Existing sandbox | Separate sandbox configuration | Live configuration only after release gate |

Do not enable V2 previews until API routing and environment references are isolated. Preserve main's executable V1 code; this documentation commit changes the branch HEAD but not the audited application source. Verify the source commit and document-only diff before tagging. Do not copy real customer data or credentials into V2. Use synthetic fixtures. Select an appropriate nearby region after measuring latency and verifying availability/cost.

## 4. Identity, authentication and registration

**Sources:** [AuthContext](../src/context/AuthContext.jsx), [route guards](../src/components/ProtectedRoute.jsx), [role guard](../src/components/RoleRoute.jsx), [onboarding service](../server/src/services/accountOnboardingService.js), [onboarding controller](../server/src/controllers/accountOnboardingController.js), [photographer signup](../src/pages/public/PhotographerSignUp.jsx), [client signup](../src/pages/public/SignUp.jsx), [recovery](../src/pages/public/ResetPassword.jsx), [recovery documentation](database-recovery/README.md).

Existing controls: Supabase-managed identities, verified bearer tokens at Express, user-scoped queries, role-aware React routing, signup field checks and duplicate submission locks, generic recovery success message, role-preserving onboarding, and published-photographer eligibility checks.

| ID | Status | Priority | Finding and required remediation |
|---|---|---|---|
| IDENT-001–006 | Confirmed | P0 | Hosted identity safeguards differ from documented recovery baseline; restore immutable identity/role/affiliation invariants, restrict grants and validate trusted initial role assignment. Review role-aware helpers and registration eligibility. |
| AUTH-001–006 | Confirmed / verify | P1 | Centralise authenticated role/account readiness checks; classify Auth outages separately from invalid sessions, introduce request timeouts and structured errors; define token expiry, revocation and sensitive-session policy. |
| AUTH-FE-001–002 | Design risk | P1 | Duplicate profile/provisioning requests and stale asynchronous state; cancel or invalidate old requests, separate provisioning errors from login failures, avoid re-provisioning on token refresh. |
| REG-001 | Confirmed | P0 | Treat mutable signup metadata as untrusted input, never as authority for permanent role or plan. Enforce role integrity independently of onboarding service. |
| REG-002–004 | Confirmed / design risk | P1 | Profile and role-specific writes are not atomic; verify exact records on uniqueness conflicts; existing clients must not depend on current public signup eligibility. |
| REG-005–010 | Verify / confirmed | P1 | Verify server password rules, email confirmation, leaked-password protection, CAPTCHA and rate limits; record terms/privacy acceptance; sanitise errors; use environment-specific approved redirects. |
| REG-011–012 | Feature | P1 | Provision free entitlements transactionally and provide recoverable incomplete-account onboarding. |
| REC-001–007 | Confirmed / verify | P1 | Distinguish password recovery from ordinary sessions, review redirect allowlists, minimise logs, introduce recent reauthentication and MFA, verify session configuration. |
| SESSION-001–005 | Confirmed / design risk | P1/P2 | Check sign-out result, clear account-specific state, invalidate pending requests and scope realtime subscriptions to identity; document token storage/XSS strategy. |

V2 account lifecycle: unauthenticated → email verification → provisioning → ready, with separate recoverable provisioning failure, password recovery and restricted account states. Subscription state is independent. Keep photographer/client roles separate from entitlements. Provision application profile, photographer record, free subscription, initial quota and consent records in one database transaction; Auth identity creation is a separate recoverable step. Protect browser routes for UX but enforce identity, role, ownership and entitlements at trusted service/database boundaries.

## 5. Database security and integrity

**Sources:** [schema recovery](database-recovery/setup/01_schema_baseline_FRESH_DATABASE_ONLY.sql), [identity recovery](database-recovery/setup/02_identity_protection_FRESH_DATABASE_ONLY.sql), live catalog and advisor metadata.

| ID | Status | Priority | Required action |
|---|---|---|---|
| DB-SEC-001–002 | Confirmed | P1 | Review exposed privileged functions and execution grants; use least privilege, explicit authorisation, fixed search paths and restricted schemas where appropriate. |
| DB-SEC-003–004 | Confirmed | P1 | Review extension placement and enable appropriate leaked-password protection. |
| DB-SEC-005–008 | Confirmed / verify | P1/P2 | Bound review results, validate moderation inputs and comments in database, review single-account lookup assumptions. Existing unique client-user constraint prevents multiple client affiliations in V1. |
| DB-PRIV-001 | Confirmed | P1 | Minimise public and client-facing fields; protect private notes, draft invoices, internal IDs and availability reasons with column grants, safe projections or separate tables. |
| DB-PERF-001 | Confirmed | P2 | Review seven unindexed foreign keys, four Auth RLS initplan findings, nine unused indexes and 24 multiple-permissive-policy findings. Benchmark before changing indexes/policies; do not remove unused indexes blindly. |
| DB-TXN-001 | Design risk | P1 | Atomic provisioning, invoice writes, booking transitions, website publishing, portfolio ordering and quota reservations. |
| DB-GRANT-001 | Confirmed / verify | P1 | Audit all exposed table and function grants; enforce critical business invariants even when requests do not pass through Express. |

Seven FK index candidates: booking/service ownership, gallery/booking ownership, invoice-item/invoice ownership, invoice-item/service ownership, invoice/booking ownership, media/gallery ownership and review/booking ownership. Review policy equivalence before combining permissive policies. Use database constraints and transactions where possible, avoid indiscriminate SECURITY DEFINER functions, and test every role boundary.

## 6. Application services

**Sources:** [services directory](../server/src/services), [API entrypoint](../server/src/app.js).

| Domain / ID | Status | Priority | Finding / recommended work |
|---|---|---|---|
| API-001–005 | Confirmed | P1 | Distributed abuse limits, security headers, sanitised structured logging, consistent error classification, explicit runtime/environment configuration and bounded requests. |
| SVC-001–006 | Confirmed / feature | P1 | Enforce price/deposit relationship in database, support fixed/percentage deposits, preserve historical terms, enforce service quotas and verified media references; paginate lists. |
| SET-001–006 | Confirmed / verify | P1 | Recent authentication/MFA for bank changes and sensitive operations, trusted write boundaries, change notifications and audit trail; separate login and business email; protect future OAuth credentials. |
| CLIENT-001–006 | Confirmed / design risk | P1 | Separate CRM contacts from Auth identity, protect internal notes, consistently exclude drafts, atomic related edits, enforce client quotas and define archival/unlinking. |
| BOOK-001–006 | Confirmed / design risk | P1 | Enforce booking rules in database, coordinate related invoices/galleries and status transitions; add deposit-aware reservations, expiry, refunds/cancellation and quota checks. |
| CAL-001–005 | Confirmed / design risk | P1 | Hide private exception reasons; enforce both times or neither; coordinate availability updates with bookings; explicit IANA business timezone and protected calendar tokens. |
| MSG-001–007 | Confirmed / feature | P1/P2 | Database message validation, cursor pagination, abuse prevention, reporting/blocking, scoped realtime subscriptions, retention and retry deduplication. |
| REV-001–004 | Confirmed | P1/P2 | Minimise public review identifiers, enforce comment bounds, paginate and tie review eligibility to trusted booking completion. |
| PUB-001–002 | Confirmed | P1 | Public data projections should expose only intended business information, not entire internal rows. |
| WEB-001–010 | Confirmed / design risk | P1/P2 | Transactional website publishing and portfolio reorder; central reserved slug registry; trusted media references and source ownership; explicit public-photo consent; cache removal; plan limits; paginated discovery/reviews. |
| DASH-001–006 | Confirmed / feature | P1/P2 | Exclude draft invoice totals from issued receivables; calculate net payments, refunds and overdue balances; use database aggregates, timezone and plan usage; advanced reporting tiers. |
| LIFE-001 | Verify / feature | P1 | Controlled account export, archive, suspension and deletion; resolve financial dependencies, revoke sessions and enforce retention. |
| FE-001–006 | Confirmed / verify | P2 | Meaningful app version, standard test scripts, review pg dependency, lazy route loading and heavy PDF/gallery dependencies, broad environment file exclusion. Comprehensive XSS scan still outstanding. |

Existing booking protections: explicit transitions pending→confirmed/declined and confirmed→completed/cancelled; photographer-created bookings initially confirmed; ownership and field allowlists; conditional updates against stale records; dependency checks; database overlap exclusion. Preserve these while implementing transactionally consistent booking rules. Calendar API bounds ranges to 45 days; messaging API validates 1–5000 characters and immutable historical content is protected by a database trigger. Conversation composite ownership FK and unique photographer/client relationship were verified. Photographer messaging currently fetches all conversation histories; replace with summaries plus selected paginated thread.

Website service already validates colours, fonts, text, slugs, approved featured reviews and source ownership. Public API filters publication state and caps several collections. Move to draft/published revisions and trusted media IDs; ensure cache and public image removal behaviour. No confirmed SSRF or XSS exploit was established.

## 7. Financial security and payments

**Sources:** [photographer invoices](../server/src/services/photographerInvoicesService.js), [client invoices](../server/src/services/clientInvoicesService.js), [Edge Functions](../supabase/functions).

Five deployed functions matched repository source: create-stripe-account (v3), create-stripe-onboarding-link (v5), sync-stripe-account-status (v4), create-checkout-session (v4), stripe-webhook (v3). JWT verification enabled for the first four and intentionally disabled for the signature-authenticated webhook.

Positive controls: authenticated invoice ownership, database-derived monetary amounts and connected account selection, integer-cent Checkout validation, stable attempt idempotency keys, signature verification with raw body, connected-account/session/PaymentIntent/metadata/currency/amount checks, pending and successful uniqueness protections in V1, restricted payment table writes and historical bank detail snapshots. These are static findings, not proof of complete payment correctness.

| ID | Status | Priority | Required remediation |
|---|---|---|---|
| INV-001–005 | Confirmed / design risk | P1 | Atomic invoice header/items, independent lifecycle and settlement state, immutable issued terms, consistent monetary precision/ranges, concurrency-safe edit/delete and manual payment recording. Review invoice number uniqueness per photographer. |
| CLIENT-INV-001 | Confirmed | P1 | Align database draft invoice access with client API visibility. |
| PAY-DB-001–006 | Confirmed / design risk | P1 | Unique current Stripe identifiers, composite payment ownership, transactional state transitions, durable event registry and partial-payment compatible constraints. |
| CHECKOUT-001–010 | Confirmed / design risk | P1 | Immutable attempt amounts, stale-session handling, manual/online conflicts, external/local recovery, configured origins, timeouts, sanitised errors/logs, currency policy, mode and API-version verification. |
| WEBHOOK-001–010 | Confirmed / design risk | P1 | Durable deduplication and transactional settlement; reconcile partial failures, unexpected states, refunds/disputes, mode mismatch, bounded bodies and retry classification. Record funds even if invoice state is unexpected. |
| CONNECT-001–010 | Confirmed / design risk | P1 | Consistent allowed origins, independent role checks, recoverable account provisioning, capability synchronisation, error/log hygiene, mode, timeouts and disconnect lifecycle. |

### 7.1 Agreed deposits and partial payment design

Support no deposit, fixed deposit or percentage of agreed service price; snapshot terms on booking and invoice. Track deposit/final due dates, accepted booking awaiting deposit, reservation expiry, confirmation when requirements are met, and cancellation/refund/reconciliation. Example: NZD 2,400 invoice, 25% deposit = 600; remaining 1,800 after verified deposit. Full gallery delivery remains subject to publication, ownership, verified settlement and download permission. Decide explicit refund/dispute entitlement policy before launch.

Manual payment interface: amount (partial or full), method (bank transfer/cash/other approved method), date, reference, notes, actor and confirmation; show previous payments, net paid, deposit remaining and outstanding balance. Require appropriate authorisation and audit history. Do not mark an invoice paid without a corresponding verified or recorded settlement. Resolve overlapping active Checkout attempts before accepting manual settlement; handle a payment arriving concurrently with cancellation/expiry without losing the transaction.

Proposed records: invoices, invoice_items, payment_attempts, payments (confirmed transactions), payment_refunds, payment_disputes, stripe_webhook_events, financial_audit_log and photographer_stripe_accounts. Replace the V1 one-successful-payment-per-invoice constraint with appropriate multiple-payment integrity, unique external transaction identifiers and atomic balance checks. Use integer minor units or exact decimal arithmetic. Derive outstanding balance from issued invoice total minus net confirmed payments/credits; distinguish overdue schedule from settlement state. Preserve actual receipts, including overpayments requiring reconciliation.

### 7.2 External payment workflow

Reserve a payment attempt with a short transaction and immutable amount/currency; create Stripe Checkout outside the transaction using a stable idempotency key; persist provider identifiers; reconcile uncertain outcomes. Do not assume idempotency keys are retained forever. Verify webhook authenticity and account/mode, durably record event IDs, process transactionally, retry safely and schedule reconciliation. Add refund/dispute handling and test duplicate, delayed and out-of-order events. Never activate paid access based solely on browser redirects.

Stripe Connect handles photography client payments to photographers. Stripe Billing handles photographer subscription payments to LensFlow. Maintain separate customer/account mappings, event handling and financial records.

## 8. Subscription architecture

Agreed direction: free-forever photographer plan without card details, useful core workflow, paid tiers based on capacity and advanced features; client accounts remain free. Prices and quotas below are illustrative NZD planning assumptions, not approved commercial terms.

| Plan | Monthly | Storage | Example differentiation |
|---|---:|---:|---|
| Free | 0 | 1 GB | 5 active clients, 3 services, 3 active galleries, 10 bookings/month, 10 portfolio images, basic website with branding, manual deposits and partial payments, messaging |
| Starter | 19 | 50 GB | Expanded client/service/gallery capacity, card payments, video, website customisation |
| Professional | 39 | 250 GB | Custom domains, branding removal, advanced reporting, reminders, calendar integration |
| Studio | 79 | 1 TB | Future staff accounts, automation, auditing, priority support |

Paid plan capacity remains subject to storage and reasonable-use limits; several features are future development. Finalise pricing, GST treatment, storage unit convention, quota semantics and unit economics before launch. Core security, recovery and access to existing business records must not be paywalled.

Signup wizard: select plan → create identity → verify email → atomically provision free account → optionally start Stripe Billing Checkout → activate paid entitlements after verified subscription state. Free accounts need no external Stripe subscription. Keep signup preference separate from actual entitlement authority.

Proposed tables: subscription_plans, subscription_plan_prices, plan_entitlements, photographer_subscriptions, subscription_events, photographer_billing_customers, storage_usage, storage_upload_reservations, account_consents.

SUB-001–005 (P1): trusted plan assignment, server/database feature enforcement, verified Billing integration, lifecycle/downgrade policy and atomic usage reservations. Upgrades activate only when verified; past due states may receive a defined grace period; cancellation preserves paid access until period end; downgrade restricts new over-quota operations rather than immediately deleting existing records. Provide export and clear retention notices. A 30-day over-quota grace period is a proposal, not a committed policy. Prevent evasion by concurrent requests, direct database writes or alternate client registration routes.

## 9. Storage, media and image processing

**Sources:** [gallery service](../server/src/services/photographerGalleriesService.js), [client gallery service](../server/src/services/clientGalleriesService.js), [media access](../server/src/services/clientMediaAccess.js), [image preview processor](../server/src/services/imagePreviewProcessor.js), [social export](../server/src/services/clientSocialExportService.js), [social processor](../server/src/services/clientSocialImageProcessor.js).

Existing private gallery controls include ownership, published state, payment-based RLS, gallery/item download flags, canonical preview paths and short-lived signed originals (60 seconds) and previews (300 seconds) in the inspected client service. View-only videos were not available in the inspected path. Sharp processing validates format and input bounds, escapes watermark XML and creates reduced-size derivatives without overwriting originals; social exports strip metadata and sanitise filenames.

| ID | Status | Priority | Required remediation |
|---|---|---|---|
| STOR-001–006 | Confirmed / feature | P1 | Public object unpublication/cache handling, verified content types, quotas, large video uploads, orphan cleanup and preservation of private gallery security. |
| MEDIA-001–007 | Confirmed / verify | P1/P2 | Bound list/detail signing workload, review direct signing TTL policy, remove duplicated access logic, review signed URL revocation limitations and invalid path handling. |
| MEDIA-008–015 | Confirmed / design risk | P1 | Independently verify uploaded objects, unique authoritative object identifiers (verify all indexes), align storage/API limits, recoverable deletion, abandoned reservations, retention and derivative accounting. |
| IMG-001–008 | Confirmed / design risk | P1/P2 | Bounded processing concurrency, durable jobs, object size before download, regeneration abuse controls, retry handling, quota accounting, native dependency maintenance and metadata privacy. |

Current gallery registration limits: 25 MiB image, 250 MiB video; private bucket was configured for up to 500 MiB. Sharp processors cap input at 25 MiB and 40 million pixels; watermark preview max edge 1600 px, social JPEG 1080 px quality 85. A decoded 40 MP RGBA buffer is about 160 MB (153 MiB) before other allocations. Do not extrapolate this as measured process memory.

### 9.1 R2 migration

Retain Supabase Auth/PostgreSQL metadata; introduce storage abstraction and migrate file bytes to Cloudflare R2. Use private originals, controlled derivatives and explicitly public website media. Authorise upload → reserve capacity atomically → issue scoped short-lived URL → direct upload → verify object existence/actual size/content → commit metadata/usage → queue derivative jobs. Reconcile abandoned objects/reservations and make deletion recoverable (request, disable access, remove object, finalise metadata, reconcile quota). Include thumbnails, previews and public copies in accounting; define multipart limits, idempotency, immutable keys, cache invalidation, backups and migration rollback.

Historical scenario (not current quotes): 100 photographers × 100 GB = 10 TB; 20 TB uncached monthly downloads; prior estimate R2 USD 149.85/month versus Supabase overages USD 1,988.37/month. Recalculate current rates, request costs, base plans, processing, backups, taxes and bandwidth assumptions before setting prices. R2 does not inherit Supabase Storage RLS; trusted signing service must independently enforce access and payment entitlements. Previously downloaded originals cannot be revoked.

## 10. Vercel and production infrastructure

**Sources:** [frontend deployment config](../vercel.json), [Express app](../server/src/app.js), Vercel read-only project/environment/firewall/deployment/drain metadata.

| ID | Status | Priority | Required action |
|---|---|---|---|
| INFRA-001 | Confirmed | P0 | Explicit V1/V2 environment separation before previews; remove hardwired V1 API destination from V2 routing. |
| INFRA-002 | Confirmed / verify | P1 | Align preview processing configuration intentionally; production-only media settings currently differ from preview. |
| INFRA-003 | Confirmed source / verify runtime | P1 | Add and measure CSP (report-only first), HSTS, nosniff, referrer/permissions policies, frame protection and no-store for sensitive responses. |
| INFRA-004 | Confirmed | P1 | Default firewall applies; neither project has custom firewall configuration. Add application-specific distributed abuse protections. |
| INFRA-005 | Confirmed / verify | P1 | No external drains returned; implement sanitised logs, error tracking, alerts and suitable retention. Built-in logs may still be available. |
| INFRA-006 | Verify | Release gate | Confirm Vercel plan and commercial eligibility, budgets and resource limits. |
| INFRA-007 | Confirmed metadata | P2 | Evaluate API/database geographic separation and measure latency; do not assume reported deployment region is every request's runtime location. |
| INFRA-008 | Verify | P1 | Confirm deployment protection, actual public reachability, root directories, build settings, hidden environment counts, secret values via authorised dashboard checks, and rollback readiness. |

Both projects reported Vercel Authentication enabled (all except custom domains), password/trusted-IP protection disabled. Environment inventory showed public-client Supabase configuration on frontend, user-scoped Supabase configuration on backend, and shared production/preview targets. No decrypted secrets requested. Frontend rewrite explicitly references V1 API. The two deployment statuses were successful on GitHub, not independent security/test certification. Security Review findings endpoint failed; no conclusion about vulnerability count is justified.

Suggested initial limits (tune through tests): onboarding 5/10 min per identity, messages 30/min/account, Checkout 5/min/account+invoice, general authenticated API 120/min/account, image processing 2 concurrent jobs/photographer. Use distributed counters and protect direct write paths; handle signed webhook retries separately. Monitor API latency/errors, Auth failures, webhook lag, unreconciled payments, upload reservations, storage discrepancy, failed jobs, database resources and cost.

## 11. Dependencies and repository security

**Sources:** [frontend manifest](../package.json), [frontend lockfile](../package-lock.json), [backend manifest](../server/package.json), [backend lockfile](../server/package-lock.json), [ignore rules](../.gitignore).

| Lockfile | Version | Package entries | Non-npm-registry resolved URLs | Missing integrity on resolved entries |
|---|---:|---:|---:|---:|
| Frontend | 3 | 241 | 0 | 0 |
| Backend | 3 | 109 | 0 | 0 |

Counts include transitive/dev/optional entries. Frontend install-script markers: core-js and fsevents; backend none marked. These are structural checks, not malware or vulnerability scans.

Locked versions at inspection: frontend Supabase JS 2.112.4, React/React DOM 19.2.8, Router 7.18.3, Vite 8.3.5, jsPDF 4.2.1, AutoTable 5.0.8, JSZip 3.10.1, pg 8.23.1, ESLint 10.9.1, Supabase CLI 2.121.0; backend Supabase JS 2.117.3, Express 5.2.1, Sharp 0.35.5, dotenv 17.4.2.

| ID | Status | Priority | Required action |
|---|---|---|---|
| DEP-001–002 | Confirmed / verify | P2 | Align compatible reviewed Supabase versions; review pg import usage before removal. |
| DEP-003 | Confirmed / verify | P1 | Pin Edge Function remote imports and verify Deno lockfile coverage. |
| DEP-004–010 | Verify / feature | P1/P2 | Fresh npm audits, dependency update monitoring, signature/provenance checks, native library maintenance, supported Node runtime, SBOM, PR dependency review. |
| GIT-001 | Confirmed | P0 | Review public visibility and restrict repository for commercial development. Preserve academic release; private visibility does not erase prior copies. |
| GIT-002 | Confirmed | P1 | Broaden ignore patterns for environment variants, credentials, dumps, local deployment config and test artifacts; preserve intentionally tracked example files and schema scripts. |
| GIT-003 | Verify | P0 | Full history secret and sensitive-data scan; review GitHub alerts. Rotate/revoke confirmed exposed credentials before considering history cleanup. |
| GIT-004–005 | Verify / feature | P1 | Protect release and integration branches; verify current HEAD/tag inventory and CI workflows; require tests/security checks before merge and deployment. |

Run in isolated checkout: npm audit --package-lock-only and --omit=dev for root and server; save JSON reports privately; npm ci with reviewed lockfiles, npm audit signatures and npm outdated where supported. Do not blindly force-upgrade packages. Scan full Git history using a reviewed Gitleaks version (redacted output), plus GitHub secret scanning/Dependabot where available. Do not print credentials or commit scan outputs containing sensitive values. No fresh vulnerability or history scan was executed in this audit.

Proposed Git flow: main preserved; v1.0.0 tag at verified release source or clearly documented doc-only successor; develop/v2 integration; feature/v2-* and fix/v2-* branches; release/v2.0.0 and v2.0.0 after release approval. Protect against force push/deletion, require relevant checks and pull requests; configure approvals suitable for a solo maintainer. Repository visibility, branch rules, secrets and deploy settings were not modified.

CI: least-privilege permissions, pinned reviewed actions, npm ci, lint, frontend/backend tests, isolated database tests, dependency/secret checks, build, isolated preview smoke tests, approval gates and rollback. Never expose production secrets to unreviewed PR code. Neither inspected package manifest had npm test script; add standard reproducible entry points. Targeted searches did not establish an independent CI workflow; verify inventory before claiming none exists.

## 12. Recovery and operational readiness

**Source:** [database recovery guide](database-recovery/README.md).

Fresh disposable project only: review and execute setup/01_schema_baseline_FRESH_DATABASE_ONLY.sql, 02_identity_protection_FRESH_DATABASE_ONLY.sql, 03_storage_buckets_FRESH_DATABASE_ONLY.sql and 04_storage_policies_FRESH_DATABASE_ONLY.sql in order. Run verify/01_environment_READONLY.sql through 05_gallery_policy_paths_READONLY.sql. Verify exact target project before every write; never replay fresh-only setup on V1.

Historical expected recovery baseline: 24 tables, 75 public RLS policies, three identity protection triggers, four buckets, 16 storage policies, zero unvalidated foreign keys. Prior verification included 30/30 gallery policy checks. Combined scripts, especially merged storage policies, still require independent fresh-project replay. Compare actual results to expected and record drift before V2 migrations. Schema-only recovery excludes original Auth identities, data, file bytes, project Auth settings, Stripe secrets/webhook registrations and Edge Function deployment.

DR-001–005 (P1): fresh installation, storage replay, Auth/data recovery, media backup and recovery objectives. Provisional commercial targets: database RPO ≤1 hour and core service RTO ≤4 hours, subject to paid capabilities and measured restore drills. Maintain offsite/encrypted backups, retention and restore verification; reconcile external payment state after database restore. Document incident ownership, alerts, containment, credential rotation, rollback, communications and recovery. Verify New Zealand privacy, tax/record retention, terms, data export/deletion, consent and hosting obligations with appropriate current guidance before launch.

### 12.1 Deferred commercial email infrastructure — V2.9

**Decision (4 December 2026):** The operator will register a LensFlow domain before commercial production. Do not purchase a domain, upgrade Supabase, or configure paid email infrastructure solely for V2.1 development. Retain hosted V2 default SMTP and email confirmation; do not weaken authentication to facilitate tests. Resend is the preferred candidate, subject to reassessment of provider pricing, limits, privacy and deliverability before deployment. Administrator-confirmed synthetic identities can verify provisioning and genuine authenticated sessions, but do not establish public signup, confirmation-link delivery, resend, or password-recovery email success. Limited default-SMTP testing with authorized recipients remains possible. 

| ID | Deferred requirement | Milestone | Status |
|---|---|---|---|
| EMAIL-001 | Register and control LensFlow commercial domain; choose a dedicated sending subdomain | V2.9 | Open |
| EMAIL-002 | Select transactional provider and verify sending domain; configure SPF, DKIM and DMARC, alignment and delivery monitoring | V2.9 | Open |
| EMAIL-003 | Configure Supabase custom SMTP with scoped credentials stored only in protected provider configuration; separate development and production credentials; verify rate limits and rotation | V2.9 | Open |
| EMAIL-004 | Create branded authentication templates for confirmation, invitation, email change, password recovery and reauthentication; preserve secure token handling and trusted redirect destinations | V2.9 | Open |
| EMAIL-005 | Enable and verify appropriate security notifications: password/email/phone changes, sign-in method linked/removed, MFA added/removed | V2.9 | Open |
| EMAIL-006 | Implement separate business transactional email integration for bookings, invoices, payments and galleries; enforce tenant authorization, idempotency, retries, bounce/suppression handling and privacy-safe logs | V2.9 | Open |
| EMAIL-007 | Verify real public signup confirmation, resend, password recovery, email change and security notifications; check expired/reused links, recipient isolation and production redirect allowlist | V2.9 / V2.10 release gate | Open |
| AUTH-PRO-001 | Enable leaked-password protection after Supabase Pro upgrade (current Free plan rejects activation); verify configuration and compromised-password rejection | V2.9 / V2.10 release gate | Open |

Operator reported hosted Auth configuration aligned (email confirmation, 12-character minimum password, secure email/password change, new registrations enabled, anonymous sign-ins and manual linking disabled, localhost:5173 site URL and localhost:5173/** development redirect). Leaked-password protection remains disabled due to plan restriction. Custom SMTP remains unconfigured. These settings are operator-reported, not independently verified through the connector. V2.1.3 registration tests: 23/23 passed; lint passed after correction. Fresh account provisioning integration passed 9/9 using administrator-created identities; real public email delivery remains outstanding. The production email release gate must remain open until end-to-end verification; never commit SMTP credentials, API keys or confirmation tokens.

## 13. Acceptance test matrix (proposed, not executed)

All tests involving mutation, adversarial inputs or payment events must use isolated synthetic V2 fixtures. Preserve historical V1 tests and add negative, concurrent and recovery cases.

| Group | Required cases |
|---|---|
| Identity | Immutable role/identity/affiliation; cross-tenant read/write denied; unverified signup; atomic provisioning retry; concurrent duplicate signup; invalid photographer; existing client of unpublished website; stale auth response; recovery-only workflow; logout failure and session invalidation |
| Settings/privacy | Sensitive bank change requires verification; audit and notification; historical invoice bank snapshot; CRM cannot modify Auth identity; private notes and calendar reasons inaccessible; draft invoices hidden; public projections minimal |
| Booking/services | Price/deposit bounds at DB; historical terms; fixed/percentage deposit rounding; concurrent quota enforcement; unavailable slot rejected; overlap race; illegal transition rejected; linked-record race; awaiting-deposit hold; expiry; late payment; refund/cancellation; timezone/DST and invalid exception ranges |
| Invoices | Atomic header/items on failure; exact totals and currency; issued revision history; restricted ownership; draft visibility; duplicate invoice number policy; paid edit/delete guard; manual partial/full recording; overpayment reconciliation; concurrent attempts; stale Checkout expiry; partial and full refunds |
| Stripe | Invalid/missing signature; wrong connected account/mode/currency/amount/metadata; duplicate event; out-of-order event; replay; external success/local failure; payment received during cancellation; webhook transient/permanent error; reconciliation; refund/dispute; onboarding provisioning recovery; capability update/disconnect |
| Subscription | Free signup without card; abandoned paid checkout preserves free; verified activation; forged client plan denied; upgrade/downgrade; grace period; cancellation; past-due handling; direct-write and concurrent quota enforcement; client records remain accessible |
| Media | Cross-tenant gallery denied; unpublished/unpaid access denied; partial payment insufficient for full delivery; gallery/item download flags; valid expiry and canonical paths; size/content validation; duplicate registration; concurrent reservations; abandoned uploads; deletion recovery; preview CPU/memory bounds; public consent and unpublish/cache removal; migration checksum/rollback |
| Messaging | Sender impersonation denied; ownership; invalid length; immutable content/read state; spam limits; retry deduplication; consistent cursor pagination; realtime cleanup |
| Website | Atomic publishing; slug conflicts/reserved routes; trusted media host/object; source ownership; publication consent; atomic reorder; unpublished data hidden; portfolio quota |
| Operations | V2 cannot reach V1; secret scan; dependency scan; headers; rate limits; full existing test suite; production build; backup restore; webhook/job reconciliation; logs redact personal data/secrets; rollback; account export/deletion/retention |

## 14. Implementation roadmap

| Milestone | Deliverables / exit gate |
|---|---|
| V2.0.1 | Baseline audit summary; outstanding verification tracked (this document) |
| V2.0.2 | Verify release SHA and doc-only delta; preserve V1/tag/backup; repository access and history scan; create develop/v2 |
| V2.0.3 | Fresh isolated V2 infrastructure and configuration; no V1 API/database/Stripe traffic |
| V2.0.4 | Reconstruct database from reviewed recovery scripts; verify constraints, grants, triggers, RLS, storage and synthetic fixtures |
| V2.0.5 | Reproduce baseline tests, lint/build, fresh dependency scans and CI gates |
| V2.1 | Identity, authentication, account provisioning, privacy and sensitive-operation security |
| V2.2 | Subscription entitlement foundation and transactional quota rules using synthetic plans |
| V2.3 | R2 storage migration, verified upload reservations, processing/reconciliation and rollback |
| V2.4 | Transactional invoices, booking deposits, partial/manual payments, ledger and reporting |
| V2.5 | Stripe Connect Checkout/webhook hardening, refunds/disputes, gallery entitlement and reconciliation |
| V2.6 | Stripe Billing paid subscriptions, lifecycle, billing portal and verified entitlement changes |
| V2.7 | Remaining API/database security, website publishing, messaging and account lifecycle |
| V2.8 | Performance: pagination, query/index analysis, code splitting, heavy dependency deferral and media processing |
| V2.9 | Observability, disaster recovery, commercial hosting, compliance, domain and transactional email infrastructure, leaked-password protection and operational readiness |
| V2.10 | Pilot with controlled users, acceptance/security tests, release approval and versioned production deployment |

Critical fixes are prerequisites throughout, not deferred to V2.7. Complete entitlement foundation before R2; complete secure customer-payment workflow before commercial Stripe Billing launch. No live payments until verified release gates are met.

## 15. Outstanding verification and next actions

- [ ] Review repository visibility, branch protections, GitHub security alerts and full redacted history scan.
- [ ] Verify current main HEAD and release tag strategy after this documentation-only commit.
- [ ] Create develop/v2 only after preserving V1; create LensFlow_V2 only after explicit target/region/cost confirmation as applicable.
- [ ] Review and replay recovery scripts on fresh disposable database; test actual data/Auth/media restore separately.
- [ ] Verify Supabase Auth dashboard settings, API exposure, grants, advisors and deployed configurations.
- [ ] Confirm Vercel plan, runtime/root settings, environment isolation, HTTP headers, real endpoint reachability, logs and Security Review inventory.
- [ ] Run fresh npm vulnerability checks, Deno dependency inventory, signatures and complete Git history scan.
- [ ] Complete frontend XSS/user-generated-content review, media preview/regeneration controllers, notification services and account lifecycle review.
- [ ] Re-run all historical tests and execute negative/concurrency/security tests on isolated V2.
- [ ] Finalise commercial plan pricing, quotas, grace/retention rules, operating costs and legal/privacy requirements.
- [ ] Complete EMAIL-001–007 and AUTH-PRO-001 (section 12.1) before commercial release; retain separate evidence for actual email delivery and synthetic provisioning tests.
- [ ] Create private, version-controlled remediation evidence and detailed test results for each finding.

## 16. Documentation and change control

This report is the single V1 baseline audit summary. Future V2 documentation should split into ROADMAP, SECURITY_BACKLOG, PRODUCTION_READINESS, DEVELOPMENT_LOG, domain audits, architecture decisions, testing evidence and deployment/recovery procedures under documents/v2/. Each finding should record ID, evidence, impact, priority, assigned milestone, remediation commit and verification outcome. Maintain a clear distinction between confirmed findings, hypotheses and tests actually executed.

The audit itself was read-only; saving this report is an authorised documentation-only commit on main. No V2 branch/database, deployment configuration, secrets, application code, Stripe transactions or database records are changed by the report. A Git-integrated deployment may automatically rebuild after the documentation commit; verify deployment behaviour separately. V1 remains the academic baseline and should not be used for live commercial processing until the relevant findings are resolved.


## V2.1.1–V2.1.3 development closeout — 4 December 2026

RLS-01 is remediated for the tested initial application role-assignment boundary. Migration 20261204080606_v2_trusted_account_provisioning is applied and local/remote migration history matched (5/5). Original ordinary role requests are captured at Auth identity creation in a private table, not authorized from mutable metadata; confirmed identities provision through a zero-argument authenticated RPC, with atomic application records and per-identity locking. Direct authenticated identity-table INSERT grants and policies are removed. Existing roles and affiliations remain authoritative. Public signup intentionally permits either ordinary role; subscription entitlements are a separate V2.2 concern.

Verification: operator reported 20/20 current onboarding service tests, 5/5 existing-account HTTP scenarios, 23/23 registration unit tests and 9/9 fresh-account integration scenarios passing, with clean lint. Independently executed 21 rollback-only database checks; hosted permission inspection confirmed denied direct INSERT, denied anonymous RPC and denied registration-intent reads. The fresh runner used administrator-created synthetic identities (including an unconfirmed identity), real password sign-ins and local Express; it verified metadata immutability, photographer eligibility, concurrent established-account retries and cleanup. All four temporary identities were removed; runner reported exact preservation of five application table snapshots. Independent post-run inspection confirmed four original trusted Auth identities, four profiles, two photographers, two clients, zero temporary identities/intents/published websites/media/Storage objects, three payments, zero pending payments and the successful Stripe test invoice remains paid. These are scoped verification results, not a fresh full regression count; earlier service tests superseded by the current RPC tests must not be double-counted.

V2.1.1–V2.1.3 complete for development scope. Actual public signup email delivery, confirmation-link browser handling, resend delivery and recovery email verification are untested and remain EMAIL-007 release gates. Hosted settings are operator-reported; unconfirmed password sign-in rejection was verified by the runner. Leaked-password protection remains deferred to Pro upgrade. Other ten RLS findings remain open. Remaining account lifecycle, session/recovery restrictions, readiness gating, abuse controls and comprehensive preproduction testing are not closed by this remediation. Next: V2.1.4 centralized authentication and account readiness.


## V2.1.4 development closeout — 4 December 2026

Centralised authentication and account readiness implemented in develop/v2. AuthContext now uses INITIAL_SESSION and Auth events as its single initialization mechanism, with deferred session-bound provisioning, validated profile identity/role, cancellation and generation guards against stale results. The coordinator distinguishes token refresh from a new session using the session identifier solely as a correlation hint; backend token validation remains authoritative. Structured API errors drive recoverable account states. Protected and role routes require a ready matching account; wrong-role navigation redirects to the correct portal. Home no longer waits indefinitely on failed provisioning.

Implementation evidence: a2aac45 (coordinator), 4375e93 (session-bound API and structured errors), 1ca7239 (provider), 416f53a (readiness UI), f9a8804 and 40d8b21 (route guards), 9d805be (home), fe8feeb (session correlation), 6ce1613 (targeted tests).

Operator reported 22/22 accountReadiness.test.mjs tests passed, zero ESLint errors, and 10/10 browser smoke scenarios passed: photographer login, refresh, single normal initialization POST, wrong-role redirect, logout/protected route rejection, client login, client wrong-role redirect, backend outage, successful retry after restart, and switching to another photographer with correct data. These results are operator-reported, not independently executed by the connector. No database migrations or hosted configuration changes were required. No new full regression run is claimed.

V2.1.4 complete for development scope. Recovery event handling is a frontend restriction only; recovery-only session enforcement across reloads and API access, password validation, sensitive operations and sign-out/session lifecycle hardening remain V2.1.5 work. Broader application request/realtime isolation, abuse controls and production email release gates remain outstanding. Next: V2.1.5 password recovery, session security and sensitive operations.
