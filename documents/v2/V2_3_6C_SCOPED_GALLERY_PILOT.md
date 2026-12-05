# V2.3.6c — Scoped gallery photo pilot
Status: controlled photo pilot ACCEPTED and reconciled on 2026-12-05. Hosted pilot disabled at closeout; local broad/pilot/video flags remain disabled. Production cutover and video acceptance are not approved. Original implementation notes below retain the historical setup sequence.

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


## Acceptance closeout — 2026-12-05 (NZDT)
User-reported local results: six pilot tests passed (80.9206 ms), ESLint clean, Vite build passed (506 ms, existing chunk/mixed-import warnings deferred V2.8), clean synchronized working tree at gate checkpoint. Subsequent preview UI integration commit e5be3f8015e88071f2d053be8f14f8f82bdc40fc was browser tested; a separate post-integration lint/build result was not supplied.

All eight photo acceptance areas passed:
1. Photographer upload/display/lightbox/refresh/persistence (8 checks).
2. Actual private R2 objects and matching sizes/types/ETags.
3. Transactional registry and reserved byte accounting, including interrupted attempt.
4. Client protected viewing with downloads disabled (6 checks).
5. Authorized original download, unchanged original file size and no generated watermark (6 checks).
6. Preview regeneration: identical result was a no-op; changed business-name watermark produced exactly one committed version; current client preview changed and original remained unchanged.
7. Photographer deletion (6 checks), including no media on client reload. Original, current preview and backup physically absent; completed deletion job with three object IDs.
8. Offline reservation reconciliation via existing recovery utility, after both eligibility deadlines and explicit operator drained-writer confirmation. Interrupted reservation 704da6e6-d44c-408d-935c-cb8db31883ec -> cancelled; successful reservation 3f7a3b1b-1514-424c-a63b-a23ed8e8ca78 -> completed. Both returned eligible:true, objectCount:0, applied:true.

| Checkpoint | Physical bytes | Registered bytes | Reserved bytes | Allocated bytes |
|---|---:|---:|---:|---:|
| Baseline | 0 | 0 | 0 | 0 |
| Upload | 1,115,992 | 568,510 | 1,642,446 | 2,210,956 |
| Preview revision | 1,137,108 | 589,626 | 1,642,446 | 2,232,072 |
| Media deletion | 547,482 | 0 | 1,642,446 | 1,642,446 |
| Final reconciliation | 0 | 0 | 0 | 0 |

Original PNG 547,482 bytes; initial WebP 21,028 bytes; replacement WebP 21,116 bytes. Original ETag unchanged across regeneration. Both R2 buckets independently listed without prefix filter at closeout and empty. Supabase Storage object count zero; gallery media count zero; three deleted registry rows, one completed deletion job, terminal reservations retained as lifecycle history. Existing synthetic gallery retained. Downloads remained disabled at closeout (operator may restore original setting via application if desired). Full inventory remains unmeasured; no inventory marker created. Hosted pilot row disabled under tenant quota lock after checking zero registered/reserved bytes, no active media/reservations/revisions/deletions. No objects deleted by closeout inspection itself; recovery was performed by operator. No schema migration or production deployment in closeout.

### Findings and follow-through
- First Vite proxy POST returned ECONNRESET after a reservation was created. No physical first-attempt upload; second operation succeeded. Cause of reset unconfirmed; byte accounting held both reservations safely. Prioritize idempotent retry with persistent operation ID and automated reservation cleanup before production.
- Manual recovery and signed URL refresh remain operator/user driven; FFprobe video acceptance/production runtime remains outstanding. Do not infer full video or production readiness from photo-only pilot.
- Legacy public-media paths are not reconciled/registered by photo pilot. Whole-gallery deletion lifecycle, retained-preview pruning and operational automation remain production tasks.
- Proceed to V2.3.7 public website, portfolio and service media with private drafts separated from explicitly published derivatives, registry/quota integration and unpublish/delete reconciliation. No broad R2 activation or full inventory attestation until migration/reconciliation and release gates pass.
