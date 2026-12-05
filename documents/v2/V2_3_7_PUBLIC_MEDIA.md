# V2.3.7 — Public website, portfolio and service media
Status: private-draft foundation locally verified; shared publication/replacement lifecycle implemented and hosted SQL checks passed. Application transport, entity attachment, delivery integration and browser acceptance pending. No public access enabled, no production deployment. V2.3.6c photo pilot closed before this work.

## Existing upload pathways inspected
- WebsiteBuilder.jsx uploads hero/about directly to photographer-website-media and stores public URLs before Save Website. photographerWebsiteService.js persists website_settings.hero_image_url, website_content.image_url, photographer_profiles.published in separate operations.
- NewPortfolioItem.jsx downloads an existing private gallery image in the browser and copies it into portfolio-media; photographerWebsiteService.js explicitly excludes R2 source images pending new workflow. Publication flag is separate from object accessibility. Existing UI does not provide a standalone upload path.
- NewService.jsx and EditService.jsx write directly to service-media, then send image_path through Express. photographerServicesService.js resolves a public URL; deactivating a service does not itself make existing public objects private.
- photographer_profiles.logo_url/profile_image_url and profiles.avatar_url exist; logo/profile slots included in draft model, branding writers and avatar-specific scope still to be integrated.

## Implemented
Migrations 20261205015419_v2_public_media_private_draft_foundation.sql and 20261205015439_v2_public_media_draft_cleanup_claim.sql (25 migrations total, applied to hosted V2 and committed).
- Registry purpose draft is valid only for R2 private bucket. Existing gallery/Supabase/public purpose mapping retained.
- Private subscriptions.public_media_assets records slot, tenant, operation ID, exact allocated WebP draft key, bytes, SHA-256, state and registry object ID. RLS enabled, no browser/runtime grants; owner-only functions, invoker.
- Allocation requires complete verified inventory, rejects active gallery pilot, locks tenant and checks registered+reserved+new bytes against quota. No real inventory marker created. Idempotent same operation; conflicting metadata rejected. Claim is exclusive. Commit registers exact private object and converts reserved bytes to registered atomically.
- Unfinished write cleanup transitions to abandoning, blocking subsequent commit while retaining reserved bytes. Committed draft deletion transitions to deleting/pending_delete, retaining registered bytes. Owner-only offline completion assumes verified absence and drained writers; do not invoke SQL completion directly without provider evidence.
- Adapter category draft maps exclusively to private bucket. No changes to R2 public access settings.
- server/src/storage/publicMediaDraftService.js validates actual JPEG/PNG/WebP single-frame input, 25 MiB input/40M pixels, auto-orients, normalizes WebP (quality 85), does not enlarge, strips embedded metadata by default, caps normalized result at 5 MiB. Slot maximum edges hero/portfolio 2400, about/service 1600, logo/profile 1024. Private create-only put after allocation/claim, ETag-bound bounded readback SHA-256 before commit. Interrupted writes retain accounting. Offline removal helper requires explicit drain and verifies HEAD absence before completion. This is internal dependency-injected orchestration; no Express endpoint/repository transport or React integration yet. Input bytes must come from an authorized bounded source; staged presigned upload workflow still to be connected.
- Six focused JS tests added; not yet run locally. Hosted rollback-only SQL checks passed: unmeasured inventory denial; idempotent reservation; exact private registration; pending delete accounting and release; interrupted write cleanup and blocked commit. Postrollback zero draft rows, active registry objects or inventory markers. Filtered advisor only intentional RLS-no-policy INFO. Supabase changelog markdown inaccessible; RLS docs available. Cloudflare public-bucket and presigned URL docs consulted.

## Publication integration requirements
Private draft must never be returned in anonymous website payload. Upload staging must be private and signed exact size/type, counted until verified cleanup. For gallery-to-portfolio source, authenticated ownership check and explicit publication permission/photographer confirmation; generate independent sanitized derivative, never expose original gallery object or URL. No automatic copying on selection.
Attach draft asset to exact owned business slot (hero: website_settings.website_id; about: website_content.content_id and section about; branding: photographer_id; portfolio: portfolio_id; service: service_id). New unsaved items need transactional creation and asset attachment; do not require arbitrary browser-supplied object keys/URLs. Existing text URL fields remain untouched pending integration.
Publish only when explicitly saved/published and relevant website/profile/section/item state permits; for services also consider authenticated booking/catalog visibility separately from public website. Maintain durable publication claim, reserve derivative bytes, immutable public key, provider verified readback, atomic attachment/pointer switch. Keep old published derivative until replacement confirmed; on unpublish or delete, block new delivery, remove exact object, verify absence and invalidate applicable cache before releasing capacity. Resolve races with shared tenant lock and durable jobs, not raw object URL substitution.
Keep public bucket nonpublic during development. Prefer application-authorized delivery (short-lived R2 signed GET for eligible published records) for local verification; production custom domain/CDN/cache invalidation to be designed before exposure. Existing legacy public URL pathways still operational and not reconciled; no full inventory attestation. Need synthetic scoped public-media pilot or completed inventory cutover before live writes, not bypass of gate.
 
## Local verification
    git pull --ff-only
    npx supabase migration list --linked
    node --test server/tests/publicMediaDraft.test.js
    npm run lint
    npm run build
    git status
Expected 25 matching migrations, 6 focused tests, lint clean, build succeeds with known deferred Vite warnings. No dependency changes or environment changes. Keep broad/private gallery pilot/video/regeneration flags false and MEDIA_STORAGE_PROVIDER=supabase.


## V2.3.7e — Publication and replacement workflow
Previous checkpoint verified by operator: 25 matching migrations, 6/6 private draft tests (454.0624 ms), clean lint, successful 550 ms build, clean synchronized develop/v2. Existing Vite warnings deferred V2.8.

Migration 20261205020229_v2_public_media_publication_lifecycle.sql applied to hosted V2 (26 migrations total). Owner-only subscriptions.public_media_publications tracks asset, tenant, exact slot/entity, operation ID, expected previous version, immutable public derivative key, bytes, SHA-256, registry object and durable state. Partial unique indexes allow one live version and one writing/abandoning version per target. RLS enabled and direct browser/runtime grants revoked. No public-facing RPC.

- Begin requires explicit confirmation, complete inventory marker, no active gallery pilot, matching retained private draft and visible owned website target. Reserves full derivative size under shared tenant lock. Current expected publication must match, including null for first publication. Same completed live operation returns its existing result; unfinished operations require reconciliation.
- Visibility predicate maps hero to website_settings.website_id; about to published about content and enabled about section; logo/profile to photographer profile; portfolio to published owned item and enabled portfolio section; service to active owned service and enabled service section. All require photographer website published. Authenticated service catalog audience is a separate integration requirement.
- Shared server/src/storage/publicMediaPublicationService.js reads only allocated normalized private draft, binds its ETag and byte count, verifies SHA-256, writes an immutable create-only public-bucket derivative, verifies readback before commit. No direct gallery original, arbitrary URL or caller-supplied object key. Public bucket MUST remain nonpublic.
- Commit rechecks current visibility, draft state and expected version under tenant lock. Atomically registers new object and moves old live publication to retiring/pending_delete. Old object retained until independent cleanup; no delete before new commit. Current lookup returns only retained live row for still-visible business target. This is an internal version pointer, not yet an update of the existing URL columns.
- Explicit withdrawal marks exact live version retiring and blocks lookup. A pending writer must be reconciled before withdrawal. Offline cleanup requires all writers drained; abandoning freezes unfinished commit while retaining reserved bytes. Physical deletion is followed by provider HEAD absence and an explicit delivery/cache withdrawal verification callback. No default cache success; actual cache implementation belongs to delivery milestone. Only then complete and release bytes. Private draft retained; draft removal blocked while any derivative or pending publication remains.
- SQL rollback-only scenario passed confirmation and target denial, reservation, commit, idempotent live operation, draft removal guard, atomic replacement, hidden website lookup, retirement, interrupted write recovery, withdrawal and final capacity release. Synthetic inventory marker and all test rows rolled back; no real R2 objects created. No live publishing, no full inventory marker, no schema changes outside V2.
- Important boundaries: business publication flags/URL columns are still legacy; application integration must coordinate changes with the same transaction/lock and withdraw derivatives when visibility changes. Current lookup rechecks state but previously issued signed URLs can survive until expiration, and direct bucket exposure would bypass lookup. Keep both bucket public access and any CDN disabled. Cleanup callback does not implement cache purge. Owner-only repository transport and staging intake remain pending, along with controlled activation. Do not treat this as production-ready or a completed browser feature. No broad regression loop.

### Local verification
    git pull --ff-only
    npx supabase migration list --linked
    node --test server/tests/publicMediaPublication.test.js
    npm run lint
    npm run build
    git status
Expected 26 matching migrations, 6 focused tests. No dependency/environment changes or database push. Keep all activation flags disabled. Next V2.3.7f: authenticated staging and Website Builder integration using actual owned target attachment and explicit publication workflow.
