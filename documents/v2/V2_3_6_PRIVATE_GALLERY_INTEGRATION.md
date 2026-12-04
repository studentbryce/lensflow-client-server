# V2.3.6 — Private gallery uploads and delivery (integration, not activated)

Date: 5 December 2026 NZDT. V2.3.5 verified by operator: 17 matching migrations, nine unit tests and lint passed, clean working tree.

## Hosted migrations
- 20261204222444_v2_private_gallery_photo_registration.sql (0fa17d0): explicit media provider, protection of R2 media metadata, additional preview reservation, atomic registry/original/preview/media registration.
- 20261204222821_v2_private_gallery_runtime_transport.sql (b3c128a): dedicated NOLOGIN role lensflow_v2_gallery_runtime; private narrowly granted SQL function resolves verified caller user ID to photographer and owned gallery. No browser or service-role access to function. No runtime password or login provisioned. No broad database credential used.

## Integrated code
- galleryPhotoUploadService.js: bounded ETag-conditional staged image reads, Sharp actual format validation and existing watermark processor, reserve preview bytes before physical writes, conditional original copy and create-only preview, atomic business registration; interrupted claim retains allocation. JPEG/PNG/WebP single-frame images only, 25 MiB original/10 MiB preview maximum.
- galleryRuntimeDb.js and galleryRuntimeRepository.js: lazy pg pool with validated configured V2 endpoint, dedicated role, CA-verified TLS, bounded pool; private fixed parameterized function. The pg dependency is not installed/committed yet, so do not enable the feature. The role remains NOLOGIN.
- galleryR2UploadController.js and photographerGalleriesRoutes.js: authenticated begin/finalize/cancel endpoints behind ENABLE_R2_GALLERY_UPLOADS=false (default), authenticated user resolves photographer and owned gallery; sanitized response errors.
- GalleryDetails.jsx / photographerGalleriesApi.js: opt-in photo workflow reserves, PUTs directly with signed headers, finalizes, refreshes registered media. No fallback to legacy provider on R2 failure. Cancellation preserves staging liability. Videos not enabled in pilot.
- galleryMediaDelivery.js, photographerGalleriesService.js, clientGalleriesService.js, GalleryDetails.jsx, Galleries.jsx: explicit provider-aware signed delivery after existing session-bound authorization. Existing clientDisplayAsset and paid/published/gallery/file download checks retained. No unsigned access or fallback on R2 signing failure. R2 original URLs 60 seconds, previews up to 300 seconds. URL refresh UX still required for longer viewing sessions.
- clientSocialExportService.js: provider-aware authorized bounded image read for export. Legacy preview generation/regeneration and deletion reject R2 records. Legacy portfolio creation/options exclude R2 until V2.3.7.
- server/.env.example: disabled feature flag and empty dedicated database settings.

## Verification and blockers
Hosted rollback-only SQL verified preview capacity, atomic media registration, byte conversion and repeated commit without duplicate accounting. Post-rollback: zero R2 media rows, zero reservations, zero registry rows and zero inventory markers. Role query confirmed dedicated role has no login/superuser/bypassrls, and anon/authenticated/service_role cannot execute the private runtime function. No new R2 objects uploaded. Seven focused JavaScript tests committed, not executed by connector; one uses actual synthetic Sharp image preparation. Supabase current connection docs consulted; changelog not retrieved. No Cloudflare changes or live deployment.

Before enabling: install and pin pg locally, provision dedicated login credential through secure local/operator process, configure actual V2 pooler/direct host and certificate, verify connection. Complete verified R2 deletion and registry state transitions; reconciliation for staged uploads, interrupted claims and expired URLs; inventory attestation and freeze all bypass writes (including public media), do not mark usage verified prematurely. Browser signed PUT, preview delivery and client payment/permission acceptance remain outstanding. R2 video validation/processing, preview regeneration/backups and gallery deletion with R2 items not yet implemented. No production activation. Keep both MEDIA_STORAGE_PROVIDER=supabase and ENABLE_R2_GALLERY_UPLOADS=false. Provider delivery is integrated, live upload pilot is not operational. V2.3.6 remains in progress.

## Local checks
    git pull --ff-only
    npx supabase migration list --linked
    node --test server/tests/galleryPhotoUpload.test.js
    npm run lint
    npm run build
    git status

Expect 19 matching migrations and seven focused tests. No db push. No live upload, broad regression or credential setup needed for these checks. Confirm existing legacy photographer/client gallery pages load. Follow-up implementation should focus on remaining functional cutover and recovery rather than repeated regression suites.
