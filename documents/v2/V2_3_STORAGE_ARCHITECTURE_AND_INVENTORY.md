# LensFlow V2.3.1 — Storage architecture and existing media inventory

**Date:** 5 December 2026 (NZDT)  
**Environment:** LensFlow_V2 (develop/v2), isolated from V1  
**Reviewed baseline:** 46e9f34e82bf790c24105bc3b6570b9019ab326a (V2.2 acceptance closeout)  
**Status:** Architecture and read-only inventory complete; proposed settings for V2.3.2. No provider resources, code paths, database schema or objects modified.

## 1. Inventory findings

Read-only queries against storage.buckets, storage.objects and public metadata in hosted V2 found:

| Bucket | Public | Maximum bytes | Objects | Recorded bytes | Unknown sizes |
|---|---|---:|---:|---:|---:|
| client-media | No | 524288000 | 0 | 0 | 0 |
| photographer-website-media | Yes | 52428800 | 0 | 0 | 0 |
| portfolio-media | Yes | 26214400 | 0 | 0 | 0 |
| service-media | Yes | 26214400 | 0 | 0 | 0 |

Client bucket permits JPEG, PNG, WebP, MP4, QuickTime and WebM. Other buckets permit JPEG, PNG and WebP. Existing application-specific limits remain authoritative where lower (e.g. gallery video 250 MB in UI, preview processing 25 MiB); confirm exact byte limits before implementation.

| Reference field | Rows examined | Nonblank |
|---|---:|---:|
| media.storage_path | 0 | 0 |
| media.thumbnail_path | 0 | 0 |
| portfolio_items.media_url | 0 | 0 |
| portfolio_items.thumbnail_url | 0 | 0 |
| services.image_url | 6 | 0 |
| website_settings.hero_image_url | 2 | 0 |
| website_content.image_url | 2 | 0 |
| photographer_profiles.logo_url | 2 | 0 |
| photographer_profiles.profile_image_url | 2 | 0 |
| profiles.avatar_url | 4 | 0 |

No existing registered media needs copying at this snapshot. These are database metadata observations, not a physical provider enumeration or proof of no provider-side orphan objects. Before cutover verify via Storage API, recheck references and freeze legacy writes; no destructive operation on storage schema. V1 was not queried. V2.2 storage summary remains unmeasured until verified accounting is implemented.

## 2. Current storage paths and migration register

Discovery via default-branch GitHub search followed by fetches of matching files on develop/v2. This is a targeted inventory, not an exhaustive repository-wide scan. At V2.3.3 run a branch-local search for storage operations, provider URLs, media columns and legacy imports.

| Source (develop/v2) | Current responsibility | Replacement |
|---|---|---|
| src/pages/photographer/GalleryDetails.jsx | Browser upload original, create media record, clean up on failure, request protected preview, signed display URLs | Reserve via Express, direct staged R2 upload, verified finalization, preview service, signed owner reads |
| src/pages/photographer/Galleries.jsx | Sign gallery display image | Owner-authorized read API |
| src/pages/photographer/NewPortfolioItem.jsx | Download private original in browser, upload distinct public copy, URL and cleanup | Authorized server-side copy/derived image, separate byte accounting, explicit publication |
| src/pages/photographer/WebsiteBuilder.jsx | Direct public bucket uploads; persist public URL | Private staging, validated publication, object identity |
| src/pages/photographer/NewService.jsx / EditService.jsx | Direct service uploads and removals, public URL parsing | Provider-backed upload, replacement and deletion workflow |
| server/src/services/photographerServicesService.js | Validate tenant service key and derive public URL | Resolve registered owned asset by object identity |
| server/src/services/photographerMediaPreviewService.js | Read original, Sharp watermark/resize, upload and register WebP | Provider adapter and reserved derivative bytes |
| server/src/services/photographerPreviewRegenerationService.js | Backup existing preview, replace same path, verify read-back | Reserve backup/replacement capacity; immutable version switch preferred; explicit retention/cleanup |
| server/src/services/galleryMediaDeletion.js | Validate and remove registered originals and previews | Authoritative deletion jobs, count bytes until confirmed absent; include tracked backups |
| server/src/services/clientGalleriesService.js | Session-bound gallery access and signed preview/original links | Preserve ownership, publication, payment/RLS and download checks before R2 signing |
| src/services/clientGalleriesService.js | Additional browser-side Supabase signing paths | Verify all callers and retire or replace before cutover |
| server/src/services/clientSocialExportService.js | Authorized original download and processing | Provider-backed read with existing entitlement checks |

Gallery originals currently use photographer/gallery/unique-file keys. Preview backup keys are not represented by media.thumbnail_path. Website uploads use photographer/section/UUID; service and portfolio use photographer/category/UUID. Existing URL-shaped public references need stable object IDs, with compatible API URL projection while transitioning. Avoid exposing private filenames, signed URLs or account IDs in logs. No new live deployment in this checkpoint.

## 3. Proposed target architecture

Keep React/Vite and Express on Vercel, Supabase Auth/Postgres and existing application-session/RLS authorization. Use AWS SDK for JavaScript v3 S3 client and presigner in Express (version selection and lockfile updates in V2.3.3). No browser S3 credentials, Workers deployment, DNS transfer or paid website plan required.

Two Standard class buckets for V2 development, proposed names:
- lensflow-v2-private-media: private originals, watermarked previews, backup versions, unpublished uploads and staging. No r2.dev or public custom domain.
- lensflow-v2-public-media: explicitly published website, portfolio and service derivatives only. Initially private while integration is developed; enable public development endpoint only when public publication workflow is ready. Never place gallery originals, staging or private drafts here. Use a dedicated custom domain for production public delivery; r2.dev is development-only and rate-limited. Public objects are accessible to anyone with their URL; unpublish must remove public copies and address cached responses, rather than merely hide a database record.

Oceania location hint if available (otherwise automatic/appropriate nearby hint); not guaranteed NZ residency. Verify actual options at bucket creation. Use isolated bucket-scoped object credentials, ideally separate private and public scopes, with secret values only in local server env and intended V2 server deployment. Production must have distinct buckets and credentials; never alter V1. CORS restrict to actual development origins and necessary methods/headers. CORS is not authorization.

## 4. Upload, finalize and delivery contract

1. Authenticated Express resolves photographer and target entity using session-bound database access. Validate purpose, MIME type and requested bytes; reserve capacity atomically against the V2.2 tenant serialization boundary. Generate opaque unique staging key and bounded expiry.
2. Return short-lived presigned PUT with required signed headers. Browser sends bytes directly to R2. Signed URLs are reusable until expiry, not one-time permissions. Do not treat content type or browser size claims as proof. Verify enforceable signed length/checksum constraints with actual SDK and provider in implementation; if unavailable, use bounded alternative upload mechanism or temporary staging plus strict cleanup. Never claim hard quota is guaranteed by a PUT URL alone.
3. Finalize via authenticated API using reservation identity, not arbitrary path. Verify provider object size/type and content as appropriate, reject mismatch, and promote verified object to a separate immutable canonical key that cannot be overwritten by the upload URL. Protect against staging changes between verification and copy using supported conditional operations or a verified transfer; validate destination independently. Retry-safe state machine: reserved/uploaded/verified/committed/cleanup. Physical extra staging/copy bytes and outstanding reservations must be accounted for, not silently free. Only committed verified references are visible. Hold reservation/cleanup liability until staging upload capability has expired and object absence is verified.
4. Generate watermark/resize with existing Sharp pipeline, reserving derivative/backup capacity. For portfolio copy use explicitly authorized source and approved public derivative. Failures leave originals safe and cleanup accountable. No assumption all large files fit Vercel processing limits; retain current image processing cap, measure memory/duration, use background processing only if necessary later.
5. Private downloads and previews: authorize using current application identity, gallery relationship, publication, existing paid-gallery rules and per-file download flag. Sign exact registered object, short expiry, private caching policy. Never serve unwatermarked photo as client preview on missing derivative. Preserve existing video policy and review entitlement-aware new video operations separately. Existing signed URLs can remain valid until expiry; no immediate revocation promise.
6. Deletion: mark pending, remove by provider API, confirm absence before releasing bytes, keep auditable retry state. No SQL deletes from storage.objects. Public cache purge on replacement/unpublish as required.

## 5. Accounting design for V2.3.4–5

Private application-owned asset/object registry with provider, bucket role, immutable key, tenant, purpose, verified byte count, MIME, status, object version/checksum evidence, linked business entity and timestamps. Unique provider/bucket/key identity; one physical retained object counted once even if referenced multiple times. Original, derived preview, portfolio public copy, public derivatives, backup and retained staging each count physical bytes. Unknown ownership/size enters reconciliation quarantine; never presume zero. Actual provider invoice metrics remain separate from instantaneous photographer quotas.

Reuse subscriptions.lock_resource_usage and effective storage quota resolver; replace storage_usage_snapshot with verified committed and reserved counts. Serialize reservations, finalization, release and plan changes in SQL; prevent positive capacity increases over limit, allow reads and deletion. No distributed transaction with R2: use durable operation state and reconciler, idempotent callbacks, explicit stale upload/cleanup procedure. Reserve temporary headroom for copies and derivatives. No hard guarantee of provider-wide cost cap from application quota alone. Account-level monitoring and usage alerts later.

## 6. Cost and provider decisions

Standard R2: current published USD rates $0.015/GB-month, $4.50/million Class A and $0.36/million Class B; free monthly 10 GB-month, 1 million Class A, 10 million Class B; direct R2 internet egress free. Infrequent Access has retrieval charges and no included free tier. Account-wide allowances, rounded billing units; no zero-cost guarantee. Prefer Standard for frequently viewed photography, and cache public derivatives at production custom domain. No Cloudflare Images/Stream purchase now.

References checked 5 Dec 2026:
- https://developers.cloudflare.com/r2/api/s3/presigned-urls/
- https://developers.cloudflare.com/r2/buckets/cors/
- https://developers.cloudflare.com/r2/buckets/public-buckets/
- https://developers.cloudflare.com/r2/reference/data-location/
- https://developers.cloudflare.com/r2/pricing/
- https://supabase.com/docs/guides/storage/schema/design

## 7. Remaining sequence

V2.3.2: guide operator through dashboard bucket creation and scoped credentials; validate settings without exposing secrets. V2.3.3: provider adapter/config and complete branch-local call-site register. V2.3.4: object metadata and verified usage. V2.3.5: reservations and cleanup. V2.3.6: private galleries, previews, downloads and deletion. V2.3.7: public website/portfolio/service publication. V2.3.8: verify empty-source cutover or migrate any newly added objects, preserve legacy read/rollback, disable legacy writes only after acceptance. V2.3.9: focused functional tests and closeout. Supabase Storage remains intact until migration verification. No historical broad regression or real media moved in this checkpoint.

Limitations: source discovery was targeted, no provider API enumeration or Cloudflare account inspection performed, no runtime tests or credentials created. Cloudflare documentation connector returned no matches; public official docs were consulted. Supabase changelog not retrieved; no schema changes. Proposed two-bucket layout, Standard class, Oceania hint, immutable final keys and staging approach are design decisions for implementation, not existing infrastructure.
