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

On 3 December 2026 the full script completed against V2 with ROLLBACK instead of COMMIT, including internal counts and financial consistency checks. A subsequent read-only query confirmed services, bookings, invoices, payments, messages and website settings remained empty. Persistent seeding and repeat-run verification are separate steps.

Test actual access using ordinary publishable-key clients and authenticated sessions, never the privileged SQL editor or secret key as proof of RLS. Public signup, payment workflows, media delivery and cross-account authorization still require independent testing.
