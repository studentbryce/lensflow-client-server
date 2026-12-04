# V2.3.3 — Storage provider abstraction

**Status:** Implementation committed; local dependency installation, lockfile commit and SDK acceptance pending. Existing application routes remain on Supabase.

## Internal interfaces

- server/src/config/storageConfig.js: defaults to Supabase, validates explicit provider selection; R2 configuration requires exact V2 bucket names, canonical account endpoint, region auto and scoped credentials. No secrets in public configuration.
- server/src/storage/storageContract.js: validates internal category/key references, byte limits, content type, expiry and normalized metadata/errors.
- server/src/storage/storageProvider.js: selects the adapter for an explicitly migrated operation; never silently falls back on a provider error.
- server/src/storage/supabaseStorage.js: uses the caller's existing session-bound client. Supports info, download, create-only upload, delete and signed GET. Legacy conditional copy and reservation-compatible signed PUT are explicitly unsupported; do not emulate them insecurely.
- server/src/storage/r2Storage.js: S3 client, HeadObject, GetObject (stream), create-only PutObject, DeleteObject, source-ETag-conditional CopyObject, signed GET and private staging signed PUT. Public categories map to the public-media bucket; gallery and staging map to the private-media bucket. Both buckets remain private until publication workflow.

All methods are internal, not authorization endpoints. A caller must resolve trusted tenant and asset identity, enforce session/role/ownership/payment rules and reserve capacity before mutation. A valid key is not proof of ownership. The low-level content-type allowlist includes text/plain solely for diagnostics; actual purpose-specific type, byte and content checks belong at the application boundary. Copy requires a verified source ETag and an exclusively allocated destination key; it is not create-only at the destination. Reads return provider-native stream/Blob bodies, not unbounded in-memory buffers. Delete does not itself prove absence; reconcile with head before releasing quota. Signed PUT explicitly requires signed Content-Type and Content-Length; URLs remain reusable until expiry. No browser or finalization route is enabled yet. SDK smoke attempts a length mismatch check; it does not establish all browser/provider constraints or reservation correctness. Do not enable R2 as the application provider yet.

## Local dependency installation and verification

The execution environment cannot resolve registry.npmjs.org, so no package manifest or lockfile was fabricated. Install both exact versions in the server package using the local Git Bash terminal. npm generates the actual lockfile:

    git pull --ff-only
    npm install --prefix server --save-exact @aws-sdk/client-s3@3.1184.0 @aws-sdk/s3-request-presigner@3.1184.0
    node --test server/tests/storageProvider.test.js
    LENSFLOW_ENABLE_R2_SMOKE=1 node --env-file=server/.env server/scripts/r2-sdk-smoke.mjs
    npm run lint
    git status --short

The 12 focused mocked tests require no cloud credentials. The live opt-in smoke uses only new synthetic keys in the two V2 buckets; verifies create, metadata, read, presigned GET, conditional cross-bucket copy, presigned staged upload, length mismatch rejection and cleanup. Keep the signed URLs private. No customer data or database records are involved. If failure, share safe diagnostic output only. Both package.json and package-lock.json must be committed together after successful installation/tests; do not stage .env.

    git add server/package.json server/package-lock.json
    git commit -m "build(v2): pin R2 AWS SDK dependencies"
    git push origin develop/v2

Review current npm audit output if install reports vulnerabilities. Do not use npm audit fix --force indiscriminately.

## Migration register

The initial source inventory is in V2_3_STORAGE_ARCHITECTURE_AND_INVENTORY.md. Connected code search covers the default branch, so an exhaustive V2-only call-site inventory still requires a local branch scan. Run before replacing call sites:

    git grep -n -E '\.storage\b|createSignedUrl|createSignedUploadUrl|getPublicUrl|storage/v1/object|storage_path|thumbnail_path' -- src server/src supabase/functions

Use results to identify legacy direct browser calls, URL projections, processing, deletion, fallback imports and any Edge Function dependencies. The initial implementation does not replace those paths. V2.3.4 will introduce asset registry and verified accounting, V2.3.5 reservations and recovery. V2.3.6–7 will migrate private/public paths, including finalization, publication and deletion. Do not switch MEDIA_STORAGE_PROVIDER or enable public domains prematurely.

References: https://developers.cloudflare.com/r2/examples/aws/aws-sdk-js-v3/ ; https://developers.cloudflare.com/r2/api/s3/api/ ; https://developers.cloudflare.com/r2/api/s3/presigned-urls/ ; https://supabase.com/docs/reference/javascript/file-buckets-createsignedurl . Supabase changelog could not be accessed; current storage docs consulted. No migrations, credential changes or provider resource changes made. V1 unchanged.
