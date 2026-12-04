# LensFlow V2 synthetic business fixtures

## Scope

Development only. Never execute against V1 or production. Target project: LensFlow_V2 (dlkgkjhshybzhydfarhg). This is not a database migration.

The seed requires the four existing confirmed synthetic Auth accounts, their trusted app_metadata fixture markers, and their exact application profile, photographer and client UUIDs. If accounts are recreated, review and update these guards before use.

## Run

1. Verify the project reference in the Supabase Dashboard. Stop concurrent application writes.
2. Open seed_business_data.sql in the V2 SQL Editor.
3. For a dry run, replace only the final COMMIT; with ROLLBACK; and execute the entire script. Check that all business tables remain empty afterward.
4. For actual provisioning, execute the original complete script with COMMIT;.
5. Verify row counts and ownership in the Table Editor or a read-only query. Repeating the unchanged script with the complete seed present is a no-op; it checks record counts and deterministic IDs, not whether every field remains unchanged. It preserves edits. Unexpected counts or identifiers cause refusal. No reset or deletion is provided.

Do not run individual fragments. The transaction, locks, identity guards and final checks are part of the safety design. The SQL guard checks exact fixture identities, not the connection URL; independently confirm the target project every time.

## Dataset

Per studio: 3 services, 5 availability rules, 1 exception, 4 bookings, 4 invoices, 4 invoice items, 1 manual payment fixture, 3 empty galleries, 1 conversation, 4 messages, 1 approved review, 1 website settings row, 1 website content row and 1 payment settings row. Total: 68 new rows.

Booking states: pending, confirmed, completed, cancelled. Invoice states in booking order: draft, sent, paid, overdue. Dates are relative to execution in Pacific/Auckland; reruns preserve dates. Tax is zero for synthetic examples. Payments are deliberately synthetic successful bank_transfer records without Stripe identifiers; no funds move. These are administrative test fixtures, not evidence that manual payments are correctly implemented in production. The overdue invoice is linked to a cancelled booking to represent an outstanding historical charge; do not treat it as a billing policy.

Websites remain unpublished unless explicitly published later via the UI. Gallery metadata contains unpublished, published/unpaid and published/paid examples; no Storage objects exist until uploaded. No genuine bank information, customer data or Stripe resources are created.

## Verification

On 3 December 2026 the full script completed against V2 with ROLLBACK instead of COMMIT, including internal counts and financial consistency checks. A subsequent read-only query confirmed services, bookings, invoices, payments, messages and website settings remained empty. Persistent seeding completed on 3 December 2026. Independent verification found 68 business rows across 14 tables. Repeat execution preserved all 14 table-content fingerprints. Photographer A and Client A populated application smoke tests passed as reported by the operator.

Test actual access using ordinary publishable-key clients and authenticated sessions, never the privileged SQL editor or secret key as proof of RLS. Public signup, payment workflows, media delivery and cross-account authorization still require independent testing.


## Photographer RLS integration tests (EF.07.6g.7b)

The read-only suite uses independent real user sessions for both synthetic photographers, with no administrative keys. Keep both studios unpublished and retain the original seeded records. It checks exact fixture IDs, not just row counts, and fails on unexpected query or transport errors. Each photographer is tested against 17 populated tables and the booking busy-times RPC (53 tests per photographer, 106 total).

Create a separate root file named .env.rls-tests.local (covered by the repository's *.local ignore rule):

```dotenv
SUPABASE_URL=https://dlkgkjhshybzhydfarhg.supabase.co
SUPABASE_PUBLISHABLE_KEY=REPLACE_WITH_V2_PUBLISHABLE_KEY
TEST_ACCOUNT_PASSWORD=REPLACE_WITH_EXISTING_TEST_PASSWORD
```

Never include a secret or service-role key in this file. Use the same password used to create the synthetic accounts. Do not commit credentials. Verify the file is ignored with git check-ignore .env.rls-tests.local.

Run from the repository root using the installed Node.js dependencies:

```bash
node --env-file=.env.rls-tests.local --test documents/test-accounts/test_rls_access.mjs
```

Expected: 106 passed, zero failed, subject to genuine hosted verification. The suite validates the V2 URL, confirmed fixture identity via Auth getUser and app_metadata, application role and business associations before testing. Sign-out uses local scope to preserve manual browser sessions. Do not change fixture records or publish websites during execution.

These tests verify read isolation only. Write authorization, client sessions, Express endpoints, public access, empty tables and real Storage objects require separate checkpoints. A passing suite is not a production security sign-off. The photographer suite passed all 106 tests on 3 December 2026 (11,657.345 ms), with no failures, cancellations or skips. ESLint also passed, as reported by the operator.


## Client RLS integration tests (EF.07.6g.7c)

The same command and .env.rls-tests.local now execute both photographer and client suites. The original 106 photographer tests remain intact. Each client adds 51 table visibility checks (17 tables, three checks each), four specific gallery checks, one payment consistency check, and two booking busy-times RPC checks: 58 per client, 116 additional tests, 222 total.

Both independent client sessions verify Auth UUID, trusted fixture marker, application role and photographer relationship. The unpublished-studio baseline expects no visible website settings/content or photographer payment settings. Clients currently see all four own invoices, including draft, under the recovered RLS policy; this expectation is not an endorsement of draft visibility for production. Only the paid published gallery is visible under the current policy. The paid invoice and manual payment are synthetic test evidence only. No actual Storage objects are tested.

Run the same command:

```bash
node --env-file=.env.rls-tests.local --test documents/test-accounts/test_rls_access.mjs
npm run lint
git status
```

Expected total: 222 tests, zero failed, subject to hosted execution. The expanded photographer/client suite passed all 222 tests on 3 December 2026, as reported by the operator. These are read-only authorization tests; write authorization, Express API access, public website visibility and actual Storage access remain separate checkpoints.


## Express API integration tests (EF.07.6g.7d)

Start the V2 Express server in a separate terminal from the repository root:

```bash
cd server
npm run dev
```

Verify server/.env targets LensFlow_V2 and contains the modern SUPABASE_PUBLISHABLE_KEY (not a secret key). Use port 3001. In a second terminal at the repository root, reuse .env.rls-tests.local:

```bash
node --env-file=.env.rls-tests.local --test documents/test-accounts/test_express_access.mjs
npm run lint
git status
```

The HTTP suite is fixed to http://127.0.0.1:3001/api and refuses redirects. It authenticates the four synthetic users with the V2 publishable key, verifies identity/role/fixture marker and association, then sends genuine bearer tokens to Express. It runs GET requests only; sign-in and local-scope sign-out create/revoke test sessions. Do not run against a different local app or publish/change fixtures during testing. The React frontend need not be running.

Expected 214 tests: 94 authentication checks (23 protected GET paths with four invalid/missing credential scenarios, public health, tampered genuine JWT), 30 authorization checks per account across four accounts. Selected private list/detail endpoints check exact fixture IDs and foreign identifiers; shared bookings are intentionally accessible to both roles under RLS. Client invoice endpoints exclude drafts, although direct RLS still permits them. Gallery checks distinguish unpublished, unpaid, paid and unrelated galleries. Busy-time RPC responses expose only occupied intervals. Error responses must have exact HTTP status and application error code; missing and foreign records must yield identical error envelopes.

The read-only Express suite passed all 214 tests on 3 December 2026 (49,565.7944 ms), with zero failures, cancellations or skips, as reported by the operator. It is not exhaustive: write endpoints, expired/revoked JWT behaviour, full positive data assertions on messages/reviews/dashboard/calendar/website, public publication tests, Storage objects and production deployment remain outside this checkpoint. No actual credentials are committed.


## Identity and privilege-escalation checks (EF.07.6g.7e)

The rollback-only SQL script test_identity_rollback.sql was executed against LensFlow_V2 on 3 December 2026. It returned 70 probes, 66 expected denials, four known weakness reproductions and zero unexpected outcomes. Both clients could directly modify their own booking amount (RLS-02); both photographers could directly change their own invoice status (RLS-03). These are unresolved production blockers, not passing security tests. Each probe was rolled back in a subtransaction and the entire transaction was rolled back. Independent before/after fingerprints of 18 tables matched. The SQL uses simulated authenticated claims rather than verifying genuine JWTs. Its Stripe account test verifies write denial on an empty table; initial provisioning remains untested.

### Opt-in Express negative PATCH suite (EF.07.6g.7e.6)

Use the existing V2 Express server on port 3001 and the existing ignored .env.rls-tests.local. Before running, stop other application writes (including browser sessions and concurrent test processes). Confirm this is the isolated original two-studio synthetic fixture environment. The script will refuse unexpected visible fixture IDs, counts, booking/invoice states, or published studios. It verifies all four Auth identities and Express identities, roles and fixture associations. It takes SHA-256 snapshots of all columns visible to the two photographer sessions across 18 tables, checks affected tables in both studios before and after each PATCH, and compares final snapshots. An unexpected outcome stops further PATCH attempts. No privileged key is used.

From Git Bash at repository root, with the local V2 Express server running in a separate terminal:

```bash
LENSFLOW_ENABLE_NEGATIVE_WRITES=1 node --env-file=.env.rls-tests.local --test documents/test-accounts/test_express_writes.mjs
npm run lint
git status
```

Expected 60 tests: four invalid-authentication requests, 18 prohibited operations per photographer, ten per client. Exact HTTP status and application error codes are asserted. The previous 214 read-only Express tests are unchanged. All 60 tests passed on 3 December 2026 (44,425.2062 ms), across five suites, with zero failures, cancellations, skips or todos, as reported by the operator. No fresh lint result was supplied for this run.

**Important:** HTTP requests are not part of the SQL rollback transaction. If a request unexpectedly succeeds, is interrupted, or any integrity check fails, stop the Express server and all application writes; do not rerun the suite or seed script. Inspect the affected synthetic rows and dependencies with a read-only V2 SQL query, compare with the seed and prior baseline, then review any targeted restoration separately. Do not perform an automatic reset or overwrite. The authenticated snapshots cover visible fixture rows in the 18 listed tables, not every possible database side effect or hidden row; an independent privileged read-only before/after verification is recommended. Do not use this suite on production or real customer data. The suite performs PATCH attempts only (plus read requests and session creation/cleanup); no media deletion, signup or Stripe operations.


### EF.07.6g.7e.7 closeout

See [RLS_SECURITY_AUDIT.md](RLS_SECURITY_AUDIT.md) for the consolidated evidence, 11 outstanding RLS findings, priorities and proposed remediation milestones. Independent post-HTTP inspection confirmed the expected counts across 18 tables (76 application rows), original booking/invoice states and both studios unpublished. Earlier privileged fingerprints were not retained for comparison across the HTTP run; the passing HTTP suite verified its own before/after visible-fixture fingerprints. The earlier rollback SQL run independently verified unchanged privileged fingerprints across 18 tables.

Cumulative baseline: 1,608 passing checks from the separate historical automated/integration runs, plus four known weakness probes (not passes). EF.07.6g.7e is complete as a verification milestone; RLS-02 and RLS-03 remain confirmed production blockers. Next: EF.07.6g.7f anonymous/public website testing; route and grant inspection completed, publication probes and genuine anonymous integration suites pending.


## EF.07.6g.7f.3 — rollback-only anonymous publication verification

Executed against LensFlow_V2 using test_public_rollback.sql (final script correction commit 246f02216d6ea5e3d98a102991c328c6c809044f). Five phases: both unpublished, A published, both unpublished, B published, both unpublished. Actual database role anon, simulated anonymous claims, no HTTP requests. Temporary portfolio metadata uses example.invalid URLs, not real Storage objects.

Results: 161 passing checks (35 exact public table ID checks, 85 private SELECT privilege denials, 20 public review RPC checks, 16 non-approved review visibility checks, five anonymous write grant checks), zero unexpected failures, plus four diagnostic probes reproducing RLS-05 and RLS-06 for both studios. Anonymous direct table reads expose published photographer user_id and approved review client_id/booking_id; restricted review RPC output does not expose those client/booking identifiers. These are open findings, not passing security checks. Phase passes: 29, 37, 29, 37, 29. First execution encountered JSON operator precedence error; corrected and rerun successfully. Independent before/after full-content fingerprints matched for all 24 application tables and storage.objects on both attempts; 76 application rows remained, zero Storage objects. Neither site was persistently published. No schema or policy changes.

Cumulative historical passing checks: 1,769 (1,608 prior + 161); eight known weakness probes across four findings (RLS-02, RLS-03, RLS-05, RLS-06), excluded from pass total. Genuine anonymous Data API and public Express HTTP lifecycle testing subsequently passed; see the closeout below. SQL tests do not verify browser rendering, network gateway behaviour or actual asset access. Run only the entire SQL file against the isolated V2 fixture project, preserving its final ROLLBACK.


## EF.07.6g.7f.4 — genuine anonymous Data API tests

Run from the repository root with the existing installed dependencies:

```bash
node --env-file=.env.rls-tests.local --test documents/test-accounts/test_public_access.mjs
npm run lint
git status
```

Only SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY are required. No sign-in or password is used, no privileged key is permitted, and neither Express nor React needs to run. The suite requires the exact V2 URL, validates that the anonymous client has no session, and verifies the expected published studio set before and after testing. It performs SELECT and read-only RPC requests only.

Expected 47 tests per run: 17 private table privilege denials (SQLSTATE 42501 and HTTP 401/403), 21 exact public table listing checks (unfiltered and scoped to each studio), three photographer lookup checks, six public review RPC checks. A network error, invalid key or unexpected response does not count as authorization denial.

Default LENSFLOW_PUBLIC_MODE is unpublished (both studios hidden). For the later controlled publication lifecycle only, set LENSFLOW_PUBLIC_MODE=studio-a or studio-b in Git Bash before the same command. The mode changes assertions, never publication state. Do not publish either studio for the initial run. Published-mode expectations reflect the original persisted seed: three active services, one website settings row, one published content row, one approved review, zero portfolio items and zero featured review associations per studio. The two published-mode exposure diagnostics report RLS-05/RLS-06 separately from the 47 security tests, without printing internal identifiers. They do not assert that an exposure is desirable or must remain present. The positive portfolio/featured review and inactive/hidden/rejected item scenarios were covered in rollback-only SQL, not this persisted integration baseline.

The operator reported all 47 tests passed in the initial unpublished-mode run. No duration or fresh lint result was supplied. A passing unpublished run does not establish positive public visibility; that requires the controlled publication lifecycle in EF.07.6g.7f.6. No schema, policy or fixture modifications are performed.


## EF.07.6g.7f.5 — public Express integration

Start local V2 Express on port 3001 in a separate terminal (cd server; npm run dev). From the repository root:

```bash
node --env-file=.env.rls-tests.local --test documents/test-accounts/test_public_express.mjs
npm run lint
git status
```

The suite performs 42 GET-only tests (five directory, 23 website, 14 protected-route tests) with the same LENSFLOW_PUBLIC_MODE expectation as test_public_access.mjs. Default unpublished. Keep both studios unpublished for the first run. Anonymous Data API and local directory pre/post checks verify the expected publication set. In the published modes, exact response envelopes, public field allowlists, fixture IDs, service prices/durations, website content and abbreviated review display names are checked. The original persisted seed has no portfolio or featured review rows. Invalid slugs, unknown and unpublished websites, query parameter overrides, invalid bearer/basic/publishable-key header invariance, and anonymous requests to protected routes are tested. No user sign-in or genuine authenticated header comparison is included; that would require a separate session-based check. No database mutations, actual asset retrieval, browser rendering, or cache invalidation checks. The operator reported all 42 public Express tests passed in unpublished mode. No duration or fresh lint result was provided. Published modes are reserved for the controlled lifecycle in EF.07.6g.7f.6.

Cumulative historical baseline after the initial 47 anonymous Data API tests: 1,816 passing checks, eight known weakness probes excluded.


## EF.07.6g.7f.6 — controlled publication lifecycle

Pre-run privileged baseline: [PUBLIC_LIFECYCLE_BASELINE.md](PUBLIC_LIFECYCLE_BASELINE.md), 24 application tables plus storage.objects, 76 application rows, both studios unpublished. Do not change fixtures between capture and execution. The runner uses the two verified synthetic photographer sessions, not a secret key. It deliberately toggles only photographer_profiles.published through owner-scoped Data API updates; the Express website save service is not used because it also writes settings, about content and featured associations. This tests the public read lifecycle, not the management save endpoint.

Keep local V2 Express running on port 3001; close other app sessions and do not run concurrent tests or writes. Run once from Git Bash at repository root:

```bash
LENSFLOW_ENABLE_PUBLIC_LIFECYCLE=1 node --env-file=.env.rls-tests.local documents/test-accounts/run_public_lifecycle.mjs
npm run lint
git status
```

The five sequential phases are unpublished, studio-a, unpublished, studio-b, unpublished. Each runs 47 anonymous Data API tests and 42 public Express tests: 89 per phase, 445 repeated executions in total (89 distinct existing tests, not 445 new tests). Published modes also report four exposure diagnostics across the two studios. The runner verifies owner identity/role/trusted fixture markers, exact owner-scoped fixture IDs, initial and final public directory state through both APIs, and 44 owner-scoped table snapshots (22 per studio). Only photographer_profiles.updated_at is excluded from those snapshots because of the publication update trigger. Independent privileged comparison of the saved 25-table baseline is still required after the run.

**Publication is real, not rollback-only.** Only synthetic data may be exposed. The runner attempts restoration in finally blocks, also after a failed child test. Signals are handled on a best-effort basis; a process kill, network outage, power loss, request timeout or expired session can prevent cleanup. Never rely on automatic restoration alone. On interruption/failure, stop other writes, inspect the two exact synthetic profiles in the V2 dashboard, and if either remains published, unpublish that specific fixture using its verified owner or the guarded recovery SQL below. Do not touch V1, reset data or rerun the seed. Confirm both flags false and independently compare the saved baseline before retrying.

Guarded emergency recovery (V2 SQL editor only; intentional persistent update of publication flags, not a rollback test):

```sql
BEGIN;
DO $restore$
BEGIN
  IF (SELECT count(*) FROM auth.users) <> 4 OR
     (SELECT count(*) FROM auth.users WHERE raw_app_meta_data->'lensflow_test_fixture'='true'::jsonb) <> 4 OR
     (SELECT count(*) FROM public.photographer_profiles) <> 2 OR
     (SELECT count(*) FROM public.photographer_profiles WHERE
       (photographer_id='c1175fd3-31cf-406e-9bf1-ac66d7c2fbcc' AND user_id='406e9fef-99c7-499f-a31c-a53e05e1865c' AND slug='lensflow-test-studio-a')
       OR (photographer_id='14d412f6-f636-4d99-890b-17c039a2fde6' AND user_id='0d062ade-8b4e-47c0-b388-cf5bed73da68' AND slug='lensflow-test-studio-b')) <> 2
  THEN RAISE EXCEPTION 'Unexpected fixture identity; abort recovery'; END IF;
  UPDATE public.photographer_profiles SET published=false
  WHERE photographer_id IN ('c1175fd3-31cf-406e-9bf1-ac66d7c2fbcc','14d412f6-f636-4d99-890b-17c039a2fde6') AND published;
END
$restore$;
COMMIT;
SELECT slug,published FROM public.photographer_profiles ORDER BY slug;
```

Normal successful terminal summary: RESTORATION VERIFIED followed by PUBLIC LIFECYCLE PASS. The corrected runner passed all five phases as reported by the operator; fresh lint verification was not supplied. Browser, CDN/cache invalidation, actual Storage assets, and management save behavior remain outside this test.

Historical distinct passing baseline remains 1,858 checks (1,816 + 42); lifecycle repeats are recorded separately, and the eight prior weakness probes remain excluded.


## EF.07.6g.7f.7 — public access verification closeout

Operator-reported initial unpublished-mode runs: 47/47 anonymous Data API tests and 42/42 public Express tests. After correction of the native URL constructor shadowing in run_public_lifecycle.mjs (commit 688acc3a6e080b21e73e5689d0d2bc8a41ce3ff8), the operator reported successful completion of all five lifecycle phases, 445/445 repeated test executions (89 per phase), and matching 44 owner-scoped table snapshots. The final public Express run reported 42 passes, zero failures/cancellations/skips/todos, 2,951.5819 ms. Fresh lint output and individual published-mode exposure diagnostic lines were not supplied; do not infer additional weakness reproductions from the lifecycle success summary alone.

Independent post-run privileged comparison against PUBLIC_LIFECYCLE_BASELINE.md (commit 30dfab97e11edcd418b15846d037a4069e1638b4): 25/25 matching table counts and fingerprints (24 application tables plus storage.objects), zero mismatches, 76 application rows, zero Storage objects. Both exact synthetic studio publication flags are false. Only photographer_profiles.updated_at was excluded from the fingerprint comparison. No emergency recovery or reseeding required. The earlier failed runner invocation occurred in the initial unpublished phase; its independent comparison also matched 25/25.

Verified publication lifecycle at the hosted Data API and local Express boundaries: neither studio public initially; only A visible when A published; both hidden after A unpublished; only B visible when B published; both hidden after B unpublished. The tested private endpoints remain inaccessible anonymously and populated public Express responses match the explicit field allowlists. The original seed has no persisted portfolio or featured review rows; positive visibility for these and inactive/hidden/rejected item restrictions were exercised in rollback-only SQL, not the HTTP lifecycle. Actual Storage retrieval, browser rendering, CDN/cache invalidation, genuine authenticated header comparison on public routes, and the website-management save workflow remain unverified.

EF.07.6g.7f is complete as a verification milestone, not remediation. The distinct historical passing baseline is 1,858 (1,608 through identity verification + 161 SQL publication checks + 47 anonymous Data API + 42 public Express). Record 445 additional repeated executions separately; do not add them to the distinct baseline. Eight confirmed weakness probes across RLS-02, RLS-03, RLS-05 and RLS-06 remain excluded from the passing count. All 11 findings remain open. Next: EF.07.6g.7g private gallery and Storage access.


## EF.07.6g.7g — essential private Storage smoke test (reduced scope)

The original exhaustive Storage checkpoint plan is intentionally reduced: the existing V1 Storage architecture is scheduled for replacement in V2.3. The live client-media policies and Express clientGalleriesService/clientMediaAccess/mediaPreviewPaths were reviewed. The current policies require studio ownership for photographer operations, and for clients a linked published gallery, paid invoice, successful payment with paid_at, and canonical preview path or permitted original path. The service returns original assets for download-approved media and canonical generated previews for view-only images. The known RLS-04, RLS-08 and RLS-11 findings remain open.

Pre-run independent comparison of PUBLIC_LIFECYCLE_BASELINE.md matched 25/25 tables; zero existing Storage objects and media rows; both studios unpublished. Run with local V2 Express on port 3001, close other app sessions, and avoid concurrent writes:

```bash
LENSFLOW_ENABLE_STORAGE_SMOKE=1 node --env-file=.env.rls-tests.local documents/test-accounts/run_storage_smoke.mjs
npm run lint
git status
```

This opt-in runner signs in the four verified synthetic accounts, checks gallery/paid invoice/payment fixtures, uploads five tiny synthetic PNG originals and five distinct WebP placeholders, inserts five media rows, and checks 14 grouped scenarios. Includes photographer ownership in both directions, unpaid/unpublished and foreign client gallery denial, paid-original access, view-only preview and original restrictions, anonymous denial, actual returned bytes and Express download routes. The WebP bytes are placeholders for testing authorization, not a validation of the watermark generator. No new gallery, invoice, payment, public website or Stripe data is created. No existing gallery flags are changed.

Expected: STORAGE SMOKE PASS: 14 scenarios; exact fixture cleanup verified. Each temporary fixture's exact media ID and original/preview paths are printed before upload. Preserve this terminal log. The runner attempts scoped Storage API removal and media-row deletion in finally blocks, verifying absence. Forced termination/network failure may prevent cleanup: stop other writes, inspect the logged fixture IDs and exact paths, remove only those synthetic objects through Storage API/dashboard (never DELETE directly from storage.objects), then remove their matching synthetic media rows. If cleanup fails, do not rerun or reseed until independent privileged inspection confirms the original 25-table baseline (profile updated_at excluded), zero objects and zero media rows. Do not execute against V1 or real customer data.

Local execution/lint pending. Positive gallery-wide downloads-disabled with paid status, expiry/revocation of existing signed URLs, actual watermark generation, video/social export, upload abuse, public bucket lifecycle, and exhaustive negative Storage testing are deferred to V2.3 and predeployment. Record grouped smoke scenarios separately from the existing 1,858 distinct historical passing checks until verified. No policy, application source or hosted fixture changes made by implementation.


## EF.07.6g.7g–7h — reduced-scope authorization closeout

Operator reported all 14 grouped Storage smoke scenarios passed, including actual original/preview bytes, cross-studio denial, unpaid/unpublished denial, view-only restrictions and anonymous denial. Five media rows and ten objects were temporary; exact cleanup verified by runner. Independent privileged comparison against PUBLIC_LIFECYCLE_BASELINE.md matched 25/25 counts and fingerprints, 76 application rows, zero media rows and zero storage.objects. Profile updated_at excluded as previously documented. No recovery required. Fresh lint output not supplied. Record 14 grouped smoke scenarios separately (1,858 prior distinct passing checks + 14 = 1,872 checks/scenarios; 445 lifecycle repeats separate). All 11 RLS findings remain open; detailed Storage testing deferred to V2.3 and predeployment, including watermark generation, expiry/revocation, gallery-wide download-disabled paid case, public assets and upload abuse. EF.07.6g.7g and 7h complete for development baseline only, not production approval. Next: essential Edge Function deployment and Stripe sandbox integration. V1 remains isolated.


## V2.0 final fixture state — 3 December 2026

See [V2.0 closeout](../v2/V2_0_CLOSEOUT.md). Photographer login emails are now lensflow.photographer1@lensflow.com and lensflow.photographer2@lensflow.com; clients retain their original example.com addresses. The guarded rename utility was successfully executed; do not rerun account creation to rename existing users. Studio A now has one connected sandbox account and V2-SEED-A-002 is paid (NZD 180). Three payment rows, zero pending, zero media and zero Storage objects at closeout. Both studios unpublished. The saved PUBLIC_LIFECYCLE_BASELINE.md is historical evidence from before these intentional changes, not the current expected state. Original seed and integration scripts may assume no Stripe connections and original invoice states; review/update fixture expectations before reuse. Do not reseed/reset or delete the successful payment just to satisfy old assertions. Latest targeted Stripe test results and fresh consolidated lint/build remain unverified.


## V2.1.1–V2.1.3 development closeout — 4 December 2026

RLS-01 is remediated for the tested initial application role-assignment boundary. Migration 20261204080606_v2_trusted_account_provisioning is applied and local/remote migration history matched (5/5). Original ordinary role requests are captured at Auth identity creation in a private table, not authorized from mutable metadata; confirmed identities provision through a zero-argument authenticated RPC, with atomic application records and per-identity locking. Direct authenticated identity-table INSERT grants and policies are removed. Existing roles and affiliations remain authoritative. Public signup intentionally permits either ordinary role; subscription entitlements are a separate V2.2 concern.

Verification: operator reported 20/20 current onboarding service tests, 5/5 existing-account HTTP scenarios, 23/23 registration unit tests and 9/9 fresh-account integration scenarios passing, with clean lint. Independently executed 21 rollback-only database checks; hosted permission inspection confirmed denied direct INSERT, denied anonymous RPC and denied registration-intent reads. The fresh runner used administrator-created synthetic identities (including an unconfirmed identity), real password sign-ins and local Express; it verified metadata immutability, photographer eligibility, concurrent established-account retries and cleanup. All four temporary identities were removed; runner reported exact preservation of five application table snapshots. Independent post-run inspection confirmed four original trusted Auth identities, four profiles, two photographers, two clients, zero temporary identities/intents/published websites/media/Storage objects, three payments, zero pending payments and the successful Stripe test invoice remains paid. These are scoped verification results, not a fresh full regression count; earlier service tests superseded by the current RPC tests must not be double-counted.

V2.1.1–V2.1.3 complete for development scope. Actual public signup email delivery, confirmation-link browser handling, resend delivery and recovery email verification are untested and remain EMAIL-007 release gates. Hosted settings are operator-reported; unconfirmed password sign-in rejection was verified by the runner. Leaked-password protection remains deferred to Pro upgrade. Other ten RLS findings remain open. Remaining account lifecycle, session/recovery restrictions, readiness gating, abuse controls and comprehensive preproduction testing are not closed by this remediation. Next: V2.1.4 centralized authentication and account readiness.
