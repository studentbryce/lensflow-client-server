# V2.3.6a — Gallery runtime database connection

Status: connection diagnostic committed; operator password provisioning, dependency installation and live connection verification pending.

Existing role lensflow_v2_gallery_runtime is NOLOGIN, NOSUPERUSER, NOBYPASSRLS, NOCREATEROLE, NOCREATEDB, NOINHERIT. Hosted catalog checks confirmed execute permission on subscriptions.gallery_photo_runtime(uuid,uuid,text,jsonb) and no direct table privileges on public.media, public.galleries, subscriptions.upload_reservations, subscriptions.storage_objects, subscriptions.storage_inventory_state. anon/authenticated/service_role cannot execute runtime function. No privilege or login changes made at this checkpoint.

## Local setup
Keep MEDIA_STORAGE_PROVIDER=supabase and ENABLE_R2_GALLERY_UPLOADS=false. Install pg only in the Express server with an exact version:
    git pull --ff-only
    npm install --prefix server --save-exact pg@8.23.1
Use LensFlow_V2 dashboard Connect > Session pooler, port 5432, exact host from dashboard. Download trusted SSL root certificate via database settings and save outside repository. Connect as postgres only for one-off administration using psql, sslmode=verify-full, sslrootcert pointing to certificate, host from dashboard, dbname=postgres, user=postgres.dlkgkjhshybzhydfarhg. At psql prompt use:
    \password lensflow_v2_gallery_runtime
    ALTER ROLE lensflow_v2_gallery_runtime LOGIN;
    \q
Use a new random password saved in password manager, not administrator password. The psql password prompt avoids cleartext in SQL history; never share passwords or password verifiers. If psql unavailable, install PostgreSQL client or use WSL with equivalent certificate path. Password/login provisioning is environment-specific, not a migration.

Set server/.env (do not commit):
    GALLERY_DB_HOST=<session pooler hostname>
    GALLERY_DB_PORT=5432
    GALLERY_DB_USER=lensflow_v2_gallery_runtime.dlkgkjhshybzhydfarhg
    GALLERY_DB_PASSWORD=<dedicated password>
    GALLERY_DB_CA_FILE=<absolute local certificate path>

The pool uses supplied CA, rejectUnauthorized=true and explicit servername; max 2 clients. Direct connection also supported with exact V2 db host and unsuffixed role, port 5432. Transaction pooler port 6543 supported for later Vercel deployment; validate separately.

## Acceptance
    LENSFLOW_ENABLE_GALLERY_DB_SMOKE=1 node --env-file=server/.env server/scripts/gallery-runtime-db-smoke.mjs
    npm run lint
    git status
Diagnostic uses separate pool while upload flag is disabled; verifies dedicated login/current user and database, function permission and absence of direct table access, then invokes read-only get with nonexistent all-zero identity/gallery and expects GALLERY_NOT_FOUND. No real reservation or media mutation, no R2 calls. Logs only safe diagnostic codes. Close pool after use. Hosted query confirmed zero identity does not exist. No live local credential available to assistant; test not executed yet.

After passing npm install/audit, diagnostic and lint, commit server/package.json and server/package-lock.json together, then push. Do not stage .env or certificate. No new schema migration; 19 remain. Do not enable uploads until lifecycle/reconciliation gate completed. Supabase changelog markdown could not be fetched; current connection, psql and role docs consulted. No fabricated lockfile.

References: https://supabase.com/docs/guides/database/connecting-to-postgres ; https://supabase.com/docs/guides/database/psql ; https://supabase.com/docs/guides/database/postgres/roles ; https://node-postgres.com/features/ssl
