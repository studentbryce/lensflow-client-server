# LensFlow V2.2 — Subscription architecture and plan definitions

**Checkpoint:** V2.2.1  
**Date:** 5 December 2026 (NZDT)  
**Baseline:** develop/v2, 7015a4e5a2d15a9cd4e0e7c2b90813805c924b93  
**Status:** Proposed development architecture; implementation begins in V2.2.2.  
**Authority:** [V2 production readiness audit, section 8 and roadmap](../LensFlow_V2_Production_Readiness_Audit.md). The original roadmap remains authoritative; financial work is deferred to V2.4–V2.5.

## 1. Scope

Create a provider-independent, photographer-scoped entitlement foundation with synthetic plan assignments, atomic resource quotas and usage reporting. Client identities remain free. V2.3 consumes storage quota interfaces; V2.6 connects verified Stripe Billing lifecycle events. Stripe Connect customer payments remain distinct. No commercial billing, paid infrastructure, R2 migration or financial redesign in V2.2.

## 2. Development plan catalogue

All values are illustrative development fixtures, not commercial commitments. Prices/storage and Free limits are inherited from the audit; other numerical capacities are proposed here to make finite quota tests practical.

| Entitlement | Free | Starter | Professional | Studio |
|---|---:|---:|---:|---:|
| Monthly indicative NZD | 0 | 19 | 39 | 79 |
| Storage GB (decimal) | 1 | 50 | 250 | 1000 |
| Active client relationships | 5 | 50 | 250 | 1000 |
| Active services | 3 | 15 | 50 | 100 |
| Active galleries | 3 | 25 | 100 | 500 |
| New bookings per calendar month | 10 | 100 | 500 | 2000 |
| Portfolio items | 10 | 50 | 250 | 1000 |
| Core booking, invoice, manual payment, messaging | Yes | Yes | Yes | Yes |
| Basic branded website | Yes | Yes | Yes | Yes |
| Online card payments, video, advanced website customisation | No | Yes | Yes | Yes |
| Custom domains, branding removal, advanced reporting, reminders, calendar integration | No | No | Yes | Yes |

Future staff, automation and advanced audit features are reserved for Studio planning but must not be advertised as available until implemented. Feature entitlement is necessary, not sufficient: deployment readiness, existing permissions and provider capabilities also apply. Manual deposits and partial payments are core features when delivered in V2.4. Security, account recovery, access to existing records, export and financial reconciliation are not paywalled.

Use exact integer bytes (1 GB = 1,000,000,000 bytes; 1 TB = 1,000 GB). Store money in integer minor units when pricing is implemented. Commercial pricing, GST, storage economics, limits, reasonable-use rules and retention terms require explicit review before release.

## 3. Proposed data model

| Entity | Responsibility | Phase |
|---|---|---|
| subscription_plans | Stable plan codes and availability | V2.2 |
| subscription_plan_versions | Immutable published entitlement revisions, allowing future plan changes without silently changing existing terms | V2.2 |
| plan_entitlements | Typed feature flags and integer quota values per version; explicit known keys and units | V2.2 |
| photographer_subscriptions | One authoritative current assignment per photographer, version, source, effective dates and lifecycle state | V2.2 |
| subscription_events | Append-only assignment history, actor/source and idempotency identifier | V2.2 |
| subscription_plan_prices | Currency, amount and cadence separate from entitlement version | V2.6 (or synthetic display fixtures earlier) |
| photographer_billing_customers | Provider customer/subscription mapping | V2.6 |
| storage_usage, storage_upload_reservations | Committed and reserved byte accounting and reconciliation | Interface in V2.2; provider-backed implementation V2.3 |

Existing photographer profile identity is the tenant key, not editable client metadata. Plan codes and version IDs are distinct. Use explicit finite limits in initial fixtures; do not overload zero to mean unlimited. No arbitrary client-supplied entitlement keys, subscription states or plan assignments. A missing or invalid assignment must not silently grant a paid plan or permit unbounded resource creation.

## 4. Provisioning and resolution

Trusted account provisioning must create a Free assignment atomically with a new photographer account, with idempotent retries. Backfill existing photographers onto the current Free version without changing identity or existing business data. Client registrations receive no assignment. A paid signup preference does not grant paid features. Free accounts require neither a payment card nor a Stripe subscription.

Resolve effective entitlements on the server/database using trusted photographer identity, current assignment, effective dates and version. Return a read-only projection for the React interface. UI gating is for usability; authoritative feature checks and quota checks occur at the mutation boundary. Preserve V2.1 session and ownership restrictions. No new privileged secrets in browser code.

## 5. Quota semantics

- Active clients: photographer-client relationships that are not archived. Until archival exists, count existing relationship rows.
- Active services: active service rows; activation consumes capacity, deactivation releases it.
- Active galleries: all non-archived galleries, including drafts and unpublished galleries; until archival exists count all rows.
- Portfolio: all existing portfolio items, including unpublished ones.
- Monthly bookings: creation events in a UTC calendar month for the initial synthetic implementation; cancellation or deletion does not restore the allowance. Use a durable usage counter/event record, not mutable booking dates. Business timezone or billing-cycle semantics can be revisited before commercial launch.
- Storage: count physical retained tenant-owned original, preview, video, portfolio, website and service bytes; committed plus reserved bytes must fit the quota. Shared references must not double-count the same physical object. Failed uploads release reservations only after appropriate cleanup/verification. Existing Supabase objects must be inventoried at migration; unknown usage is not zero.

For stock resources use authoritative database counts with serialized tenant mutations or transactionally maintained counters. For monthly usage use atomic counters with idempotent operation identifiers. Serialize quota-consuming changes and subscription transitions on a consistent tenant lock; check and write in one transaction. Apply to all relevant creation/reactivation paths, including client-driven operations on behalf of a photographer. Reconcile counters against authoritative records. Do not treat a preliminary API usage read as a reservation. Storage enforcement becomes complete in V2.3; do not claim current Supabase uploads are quota-enforced from this architecture alone.

## 6. Synthetic lifecycle and downgrade rules

Free -> higher synthetic plan -> lower synthetic plan, with trusted development-only operations and auditable history. No public self-service paid activation. Production activation requires verified billing state in V2.6. Effective plan changes and resource creation must use a consistent serialization rule.

Downgrade preserves existing records and media, permits reads/export and normal completion of existing financial obligations, and blocks new operations that increase an over-limit resource. Reducing usage is allowed. Do not delete data automatically. Premium feature access changes need clear UI messaging; do not break existing payment reconciliation or gallery delivery solely because the photographer downgraded. Grace periods, past-due behavior, renewal, cancellation and retention notifications are commercial-policy decisions for V2.6/V2.9; no 30-day grace period is assumed approved.

## 7. Development checkpoints and testing

V2.2.2 schema and synthetic catalogue; V2.2.2b administrator and invitation schema; V2.2.3 atomic Free provisioning/backfill and invitation redemption; V2.2.4 entitlement resolution; V2.2.5 transactional quota mutations; V2.2.6 usage projections and storage interface; V2.2.7 Express subscription and administrator API; V2.2.8 photographer UI and signup invitations; V2.2.9 administrator portal and subscription transitions; V2.2.10 focused integration and closeout. Combine related changes where practical.

Focused acceptance: Free assignment on photographer creation, no client assignment, idempotent provisioning, correct resolved flags/limits, limit boundary and concurrent creation, allowed existing-record access after downgrade, usage decrement for stock resources and no booking allowance restoration after deletion, synthetic upgrade/downgrade, and no cross-tenant assignment access. Test only changed paths and necessary integrations at each checkpoint. Consolidate broader regression at milestone closeout and system acceptance at V2.10. Fix critical defects before progression; record non-blocking issues. No new tests executed for this documentation-only checkpoint.

## 8. Decision and limitations

This design preserves the original milestone order. The paid capacity values, versioned plan catalogue, decimal storage units and UTC development quota window are proposed implementation defaults, not user-approved commercial terms. Schema names and interfaces are subject to compatibility review in V2.2.2. No application code, hosted schema, records, payments or deployment settings changed by this checkpoint. The next checkpoint is V2.2.2 — Database subscription and entitlement schema.

## 9. Non-billed subscription grants (approved addition)

Separate entitlement plan from billing source. Supported assignment sources: free, paid, complimentary, grandfathered, uat, synthetic. Complimentary/family, grandfathered and UAT grants may use any published plan without Stripe Billing charges; synthetic grants are development-only. Normal quotas, ownership and session controls still apply. No client-facing grant mutation. Use trusted platform administration (initially controlled database operations, later administrator UI), with grant reason, granting actor, effective time, optional expiry and audit event. No scheduled expiry does not imply irrevocability. Expiry or revocation returns the account to Free unless a separately verified valid assignment is available. An existing paid subscription must be reconciled before conversion to non-billed access; do not imply cancellation of external billing. The V2.2 schema reserves paid source but paid activation is disabled until V2.6. The administrator portal is included in V2.2.9. Keep family/tester identity details out of the public repository.

V2.2.2 uses a private subscription schema with no ordinary browser access; the later entitlement resolver exposes only the necessary authorized projection. Catalogue versions are published by trusted operators; never edit an assigned published version in place. Current assignment and append-only event history are updated together in later provisioning/transition operations. No grant is issued by this design update.

## 10. Administrator portal and invitations (approved scope)

Platform administration is independent of photographer/client roles and plan entitlements. Maintain a private administrator membership registry keyed by Auth user ID, provisioned only by a trusted operator. No public administrator signup, automatic administrator grants or access to private tenant content. Require validated application sessions and administrator membership on every administrative operation; require appropriate step-up authentication for sensitive changes. Bootstrap the first administrator separately after identity verification. V2.2.9 includes dashboard, photographer lookup, subscription grants/revocation, invitations, read-only plan catalogue and activity log; usage depends on V2.2.6/V2.3, billing on V2.6.

Invitations grant a published non-Free plan with complimentary, grandfathered, UAT or development-only synthetic source. Generate high-entropy random secrets server-side, store only SHA-256 digests, reveal the secret once, never log it. Each invitation has an independent redemption deadline, optional normalized verified-email restriction, finite redemption count, optional grant duration in days and revocation metadata. Use single-use email-bound invitations by default for family and grandfathered access. Redeem only after verified photographer identity, with an atomic transaction locking the invitation and tenant, checking remaining capacity and expiry, assigning the plan and recording redemption plus subscription event. Retries are idempotent; invalid invitations must not silently grant access or consume capacity. Never replace a paid assignment without verified billing reconciliation. Invitation revocation prevents future redemption; existing grants require separate revocation. No actual invitations or administrators seeded by V2.2.2b.

New private tables: platform_administrators, subscription_invites, subscription_invite_redemptions and administrator_events. The schema alone does not implement login, invitation issuance/redemption or admin endpoints; these follow in the listed checkpoints. No administrator credentials or real recipient identities in Git.
