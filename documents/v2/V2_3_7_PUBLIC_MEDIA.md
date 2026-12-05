# V2.3.7 — Public website, portfolio and service media
Status: private-draft foundation implemented; application upload/publication integration and browser acceptance pending. No public access enabled, no production deployment. V2.3.6c photo pilot closed before this work.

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
