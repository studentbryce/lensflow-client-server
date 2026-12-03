# Supabase Edge Functions — deployment and recovery

LensFlow stores five Deno/TypeScript Edge Functions for Stripe workflows, separate from the PostgreSQL functions in the database schema.

**V2 status (3 December 2026):** The dedicated LensFlow_V2 project has recovered schema and Storage configuration. All five hardened Edge Functions have migrated to modern Supabase API keys; 490 offline Deno tests and the earlier five runtime type checks have passed locally. No hosted Edge Function deployment or Stripe webhook registration has been completed. Historical V1 evidence does not establish V2 integration readiness.

## Function inventory

| Function | Purpose | Gateway JWT setting at EF.07 |
|---|---|---|
| `create-stripe-account` | Create photographer connected account | true |
| `create-stripe-onboarding-link` | Generate onboarding link | true |
| `sync-stripe-account-status` | Refresh connected account status | true |
| `create-checkout-session` | Create invoice Checkout session | true |
| `stripe-webhook` | Verify signed Stripe events and reconcile payments | false |

Source: `supabase/functions/<function-name>/index.ts`. See [SOURCE_MANIFEST.md](SOURCE_MANIFEST.md) for historical archive paths and hashes, not current V2 source hashes.

## Target isolation

- Branch: `develop/v2`.
- Supabase project: LensFlow_V2, reference `dlkgkjhshybzhydfarhg`.
- Stripe: dedicated LensFlow_V2 sandbox only.
- Do not deploy to the original V1 project, import real customer records, activate live payments or disable legacy API keys while application migration is unverified.

## Runtime environment

The hosted platform supplies:

| Variable | Purpose |
|---|---|
| `SUPABASE_URL` | Target project URL |
| `SUPABASE_PUBLISHABLE_KEYS` | JSON dictionary of named publishable keys |
| `SUPABASE_SECRET_KEYS` | JSON dictionary of named privileged keys |

The shared `_shared/supabaseKeys.ts` loader selects the `default` entry, validates the appropriate modern key format, and rejects missing or invalid configuration without legacy fallback. Browser-facing handlers require both key types; the webhook requires only the secret key. The publishable key is not a user JWT; the secret key bypasses RLS and must never be exposed to the browser.

Custom runtime configuration in the V2 Dashboard:

| Variable | Development value |
|---|---|
| `APP_ENV` | development |
| `APP_BASE_URL` | http://localhost:5173 |
| `ALLOWED_ORIGINS` | http://localhost:5173,http://127.0.0.1:5173 |
| `EXPECTED_SUPABASE_PROJECT_REF` | dlkgkjhshybzhydfarhg |
| `EXPECTED_STRIPE_ACCOUNT_ID` | acct_1UiPnZKFIyQ1HDoE |
| `STRIPE_MODE` | test |
| `STRIPE_SECRET_KEY` | actual dedicated V2 sandbox sk_test_ key, never committed |
| `STRIPE_WEBHOOK_SIGNING_SECRET` | matching V2 webhook signing secret, deferred until EF.09 |

Set custom secrets through [V2 Edge Function Secrets](https://supabase.com/dashboard/project/dlkgkjhshybzhydfarhg/functions/secrets). Do not override the platform-provided Supabase key dictionaries or use a dummy webhook secret. The webhook must fail closed until the genuine signing secret is configured.

## Authentication and deployment gates

The current `supabase/config.toml` explicitly sets gateway JWT verification on for the four browser-facing functions, and off for the Stripe webhook. EF.07.7 must review hosted gateway compatibility with modern API keys and user JWTs. The handlers themselves verify the authenticated user, role and ownership, or the Stripe signature, regardless of gateway settings. CORS restricts browser origins; it is not authentication.

Do not deploy before EF.07 acceptance. EF.08 will use the verified V2 target and reviewed per-function configuration. Do not use a global no-JWT-verification override for all functions. Check CLI deployment help and preserve shared imports, Deno configuration and dependency lockfile.

EF.09 will register the connected-account sandbox event destination at:

```text
https://dlkgkjhshybzhydfarhg.supabase.co/functions/v1/stripe-webhook
```

The current webhook processes `checkout.session.completed` and `checkout.session.expired`. Confirm the matching Stripe event scope and API version before registration. Never reuse the V1 signing secret.

## Verification before deployment and production

From `supabase/functions`, run:

```bash
deno test --allow-env
deno check create-stripe-account/index.ts create-stripe-onboarding-link/index.ts sync-stripe-account-status/index.ts create-checkout-session/index.ts stripe-webhook/index.ts
```

Run tests without loading actual payment secrets. Expected regression baseline: 490 tests. Source review must confirm strict configured origins, pinned SDK dependencies, sandbox account and target guards. Hosted tests must verify unauthenticated/unauthorized rejection, real user JWT compatibility, account creation/onboarding, Checkout, signed webhook handling, replay/duplicate handling and database state using disposable V2 records. Verify deployed frontend API routing and redirects independently.

See [DEPLOYMENT_CHECKLIST.md](DEPLOYMENT_CHECKLIST.md) for historical recovery checklist context; the current EF.07–EF.10 gates take precedence for V2.

Production readiness requires additional financial architecture work, including atomic settlement, manual and partial payment reconciliation, refunds/disputes and broader operational/security verification. Passing offline tests is not production approval.

If `documents/stripe-webhook-index.ts` remains in the repository, treat it as historical reference only; deploy from `supabase/functions/stripe-webhook/index.ts`.
