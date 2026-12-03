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

Expected total: 222 tests, zero failed, subject to hosted execution. The client extension has not yet been executed with live credentials. These are read-only authorization tests; write authorization, Express API access, public website visibility and actual Storage access remain separate checkpoints.
