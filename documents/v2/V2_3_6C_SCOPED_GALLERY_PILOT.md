# V2.3.6c — Scoped gallery photo pilot
Status: gate implemented and configured in hosted V2; local focused verification and actual browser acceptance pending. Broad R2 activation remains disabled. No R2 objects created during gate implementation.

## Scope and baseline
Previous full unfiltered R2 listing: lensflow-v2-private-media and lensflow-v2-public-media each zero objects / zero bytes. Supabase storage.objects empty. Selected synthetic identities verified using trusted auth.users.raw_app_meta_data fixture markers:
- lensflow.photographer1@lensflow.com
- lensflow.client1@example.com
- V2 Seed - Published paid, gallery fff71f3b-26cf-adf5-512a-ed4bf39733aa
- Existing paid invoice, published gallery, downloads initially enabled.
- Free subscription retained (1,000,000,000-byte plan quota). Pilot cap 104,857,600 bytes (100 MiB), not a new subscription or a measured whole-tenant storage total.

Migration 20261205000154_v2_scoped_gallery_storage_pilot.sql (23 total) creates a private, owner-managed gallery_storage_pilots table and scope/admission/status functions; updates existing reservation, claim and preview allocation functions. No fixture IDs seeded in migration. A separate operator transaction dynamically resolved the selected synthetic photographer/client/gallery and confirmed empty scoped baseline before inserting one enabled pilot row. Database pilot status: enabled true, limit 104857600, registered 0, reserved 0, inventory markers 0, storage_usage_snapshot measurement_status unmeasured. No billing, gallery payment or subscription changes.

Cap uses lower of plan quota and pilot ceiling, charges all known registered and reserved bytes for this photographer conservatively. Covers staged and canonical copies, preview allocation, replacement preview, backups and pending deletions. Scope enforced inside transactional admission under the existing tenant lock, before reservation retry/signing and claim. Active pilot excludes other galleries for R2 admission, including if a full inventory marker is accidentally introduced later. JPEG/PNG/WebP only. The trusted fixture checks re-resolve actual current gallery ownership and both synthetic identities. Full-inventory behavior remains available for nonpilot tenants with an actual verified inventory marker. The selected pilot has none. No inventory attestation performed.

Express checks an independent local-only ENABLE_R2_GALLERY_PILOT flag, explicit gallery ID and narrow database status. No pilot routing on Vercel or production mode. Broad and pilot flags must not both be true; when conflicting, neither is enabled. Nonselected galleries continue normal Supabase workflow with broad flag false. Selected configured gallery is paused when pilot flag false or database gate declines; no application legacy-upload fallback. New detail response r2Pilot and r2PilotPaused, photo-only selection and allocation banner. Banner represents known allocated bytes including reserves, not physical used bytes or entire account quota. Legacy direct Supabase writes elsewhere are not frozen or counted by this pilot; use only normal application workflow and synthetic files. No new direct-storage policies in this checkpoint.

## Local verification, before browser testing
    git pull --ff-only
    npx supabase migration list --linked
    node --test server/tests/galleryPilot.test.js
    npm run lint
    npm run build
    git status
Expected 23 matching migrations and 6 focused tests. Hosted rollback-only checks passed scope, unmeasured status, photo-only admission, reservation/preview/revision ceiling, and pause. Filtered Supabase advisor reported only intentional private table RLS-enabled-no-policy info. Supabase current function/RLS docs consulted; changelog markdown not accessible. JavaScript tests committed, not executed in operator environment. No dependency changes.

Add to existing server/.env (no secret changes):
    MEDIA_STORAGE_PROVIDER=supabase
    ENABLE_R2_GALLERY_UPLOADS=false
    ENABLE_R2_GALLERY_PILOT=false
    GALLERY_R2_PILOT_GALLERY_ID=fff71f3b-26cf-adf5-512a-ed4bf39733aa
    ENABLE_R2_GALLERY_VIDEOS=false
    ENABLE_MEDIA_PREVIEW_REGENERATION=false

After local verification passes, change ONLY ENABLE_R2_GALLERY_PILOT=true, restart local Express and frontend if needed, sign in as Photographer 1, open existing published paid gallery; expect R2 photo pilot banner at 0.00 / 100 MiB, other gallery unchanged. Use one small non-personal JPEG or PNG first, ideally < 2 MiB. Inspect original + watermark, refresh after signed URL expiry, toggle allow_downloads false then client preview viewing, restore true and verify original download. Leave uploaded photo intact for physical inventory and accounting checkpoint; do not delete or attempt recovery yet. Do not share signed URLs or credentials. Browser result still pending.
 
Pausing: set ENABLE_R2_GALLERY_PILOT=false and ENABLE_MEDIA_PREVIEW_REGENERATION=false, restart local Express (leave ID configured). Existing R2 viewing/deletion remains provider-aware. Database row may be disabled by operator under tenant lock after writers drained. Before full cutover close pilot and reconcile all registry/reservation/preview objects; do not attest full inventory prematurely. Existing offline recovery requires disabled upload flags, passed cleanup_after and confirmed drain/provider absence. No scheduling or automatic cleanup in this stage. No production deploy, video enablement or Cloudflare changes.
