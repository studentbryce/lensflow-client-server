# V2.3.4 — Storage object registry and verified usage accounting foundation

Date: 5 December 2026 NZDT. V2.3.3 dependency commit 43f4b5439e48572afbcf696b5ed04f649e60f509 verified on develop/v2; operator reported 12 mocked tests, nine live SDK checks, zero npm vulnerabilities and clean lint. Earlier SDK failure was an invalid synthetic key prefix, corrected in 2c0dcc6.

Migration 20261204213438_v2_storage_object_registry.sql applied to isolated LensFlow_V2 and committed in 8fb5f680c93650d534f0bd127958d918162642eb.

## Scope

Internal subscriptions.storage_objects records physical provider/bucket/key identity, photographer, purpose, optional business entity, verified bytes, metadata and lifecycle. Unique provider/bucket/key prevents duplicate accounting. Retained and pending_delete count; deleted does not. R2 bucket/category and legacy bucket/category combinations are constrained. Private registry and inventory tables have RLS with no browser policies or ordinary role grants. No browser-facing mutation RPC added.

subscriptions.registered_storage_bytes(uuid) computes a registry subtotal. subscriptions.storage_inventory_state holds an operator-attested complete inventory marker, but no markers are set. subscriptions.storage_usage_snapshot retains the existing unmeasured/null committed/reserved usage contract while adding registered_bytes and inventory_verified_at. A registry subtotal of zero is not proof of total physical usage. Both photographers remain unmeasured because legacy writes still bypass the registry and reservations are not implemented. Existing usage summary and UI contracts remain unchanged. V2.3.5 must integrate transactional reservations and trusted server-side registration/finalization, including current entitlement lock and verified provider metadata; V2.3.6–8 must reconcile inventory and retire bypass paths before enabling verified total usage. Do not set inventory markers prematurely. Entity link is informational until trusted writer validates its ownership. Lifecycle transitions and immutable identity must be enforced in the trusted write workflow; these are not yet exposed. Unknown ownership or bytes remain reconciliation issues, not zero.

## Focused verification

Rollback-only SQL used two marked synthetic photographer identities. Inserted synthetic registry rows only (no R2 objects):
- A: original 1000, preview 200, backup 100, public portfolio 300 = 1600 bytes; B: 500 bytes.
- Pending deletion retains 1600 bytes.
- Simulated verified deletion of original yields 600 bytes.
- Duplicate physical key rejected across tenants.
- Subscription summary stays unknown/unmeasured, used null, registered_bytes 600.
- Rollback confirmed zero registry records, zero inventory markers and two unmeasured photographers.

The synthetic state transition tests accounting, not physical deletion verification. Security advisor reports intentional informational RLS-enabled/no-policy findings on both private tables; no other registry-specific finding returned. Supabase changelog markdown could not be retrieved; current API security/RLS documentation consulted. No new storage secrets, Cloudflare resources, application routes or media objects modified. V1 untouched.

## Local handover

git pull --ff-only
npx supabase migration list --linked
git status

Expect 16 matching local/remote migrations. No db push or repeated broad regression required: hosted migration already applied. Confirm existing subscription page still loads and displays unmeasured storage. Complete branch-local storage call-site inventory before migration; git grep command is in V2_3_3_STORAGE_PROVIDER_ABSTRACTION.md.
