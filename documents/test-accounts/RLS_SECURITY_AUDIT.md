# LensFlow V2 — RLS and authorization security audit

Audit date: 3 December 2026
Scope: EF.07.6g.7a–7e, isolated LensFlow_V2 (dlkgkjhshybzhydfarhg), develop/v2.
Status: development authorization baseline verified; NOT production security approval.

## Evidence and test results

The environment contains four confirmed synthetic Auth accounts (two photographers and two clients), eight application identity rows, and 68 synthetic business records across 14 tables. Both studio websites are unpublished. No connected Stripe accounts or real Storage objects were present at the audited baseline.

The read-only schema audit inspected 24 public application tables (all RLS enabled), 75 public application policies, effective anon/authenticated privileges, 20 public/private application functions, identity protection triggers, and 16 Storage policies across four buckets. No literal unrestricted true predicates were found among the 75 policies; this is not proof of correct authorization. Security Advisor at EF.07.6g.7a reported zero errors and eight warnings (five authenticated SECURITY DEFINER execution, two anonymous SECURITY DEFINER execution, one leaked-password protection disabled).

| Suite | Executed | Passing security checks | Known weakness probes | Evidence |
|---|---:|---:|---:|---|
| Application automated tests | 556 | 556 | 0 | Operator-reported prior regression run |
| Edge Function automated tests | 490 | 490 | 0 | Operator-reported prior regression run |
| Photographer RLS reads | 106 | 106 | 0 | Genuine sessions; operator-reported 11,657.345 ms |
| Client RLS reads | 116 | 116 | 0 | Genuine sessions; operator-reported expanded 222-test pass |
| Express HTTP reads/authentication | 214 | 214 | 0 | Genuine sessions, local Express; operator-reported 49,565.7944 ms |
| Transactional identity/write probes | 70 | 66 | 4 | Executed against V2 under simulated authenticated claims |
| Express negative PATCH requests | 60 | 60 | 0 | Genuine sessions, local Express; operator-reported 44,425.2062 ms |
| Total | 1,612 | 1,608 | 4 | Cumulative historical baseline, not one simultaneous run |

The 60-test Express write run had five suites, zero failures, cancellations, skips or todos. It includes four invalid-authentication requests, 18 prohibited operations per photographer, and ten per client. No new lint result was provided for this run. Do not count the four reproduced weaknesses as successful security denials.

## Confirmed controls

- Exact owned fixture IDs and cross-tenant read isolation across 17 populated tables for both photographers and clients, subject to the current publication/payment policies.
- Genuine JWT validation on selected protected Express endpoints; missing/invalid credentials, publishable keys used as bearer tokens, tampered JWT, wrong role, foreign identifiers and spoofed query identity tested.
- Identity update guards, cross-studio write denial, client invoice write denial, payment insert/update privilege denial, sender impersonation, message-content immutability and unauthorized review moderation tested in rollback-only SQL.
- Negative PATCH checks verified ownership field rejection, role boundaries, foreign record denial, selected booking/invoice state transitions and before/after authenticated fixture fingerprints.
- Stripe account UPDATE privilege denial was tested on an empty table; this does not establish authorization for populated Stripe accounts or the full Stripe workflow.

## Persisted-data verification

The rollback-only SQL execution independently compared full-content fingerprints across 18 tables before and after execution; all matched. Each probe rolled back in a subtransaction and the outer transaction ended with ROLLBACK.

After the operator reported the 60 HTTP tests passed, a separate privileged read-only inspection confirmed counts across the same 18 tables, including 76 application rows (eight identity rows plus 68 business records), zero Stripe account rows, both studios unpublished, four expected booking/invoice states per studio, three active services, one approved review and one published content record per studio. Current table fingerprints were retrieved, but earlier privileged fingerprint values were not retained for a historical comparison across the HTTP run. The HTTP suite's passing before/after snapshots establish unchanged *visible fixture data*, not an independent privileged full-database fingerprint match. No automatic recovery or reseeding was performed.

## Findings register

Priority is a production-impact assessment, not an assertion that every finding is exploitable. All findings remain open. RLS-02 and RLS-03 were reproduced at the database role layer using synthetic records and rolled back. Other findings are based on policy/schema/source inspection unless noted.

| ID | Finding | Priority | Evidence / status | Proposed milestone |
|---|---|---|---|---|
| RLS-01 | Initial application role assignment is not restricted by profile INSERT ownership alone | High | Policy gap; fresh signup and provisioning not tested | V2.1 |
| RLS-02 | Client can directly modify own booking total | High | Runtime reproduced for both clients (2 probes); production blocker | V2.7 booking/API hardening |
| RLS-03 | Photographer can directly change owned invoice status to paid | High | Runtime reproduced for both photographers (2 probes); production blocker | V2.4 |
| RLS-04 | Media favourite insertion lacks referenced-media eligibility check | Medium | Policy review; actual media objects not tested | V2.3 |
| RLS-05 | Published photographer table exposes internal identifiers and contact fields | Medium | Grants/policy review; distinguish intentional contact fields from unnecessary identifiers | V2.7 |
| RLS-06 | Public review table exposes client and booking identifiers | Medium | Grants/policy review; restricted review RPC exists | V2.7 |
| RLS-07 | Payment invoice/client consistency lacks composite FK | High | Schema review; ordinary clients have no payment writes | V2.4 |
| RLS-08 | Public bucket objects may remain reachable after unpublishing | Medium | Architecture review; actual objects not tested | V2.3 |
| RLS-09 | Calendar integration OAuth tokens readable by associated photographer | High | Schema/grant/policy review; token-bearing fixture not tested | V2.7 |
| RLS-10 | Notification update is not restricted to read status | Low | Policy review; runtime test outstanding | V2.7 |
| RLS-11 | Gallery metadata and Storage payment eligibility checks differ | Medium | Policy review; harmonize settlement and access conditions | V2.4 / V2.3 |

Additional finding: direct client Data API reads include own draft invoices (confirmed in 222-test suite), while client invoice Express list/detail endpoints exclude drafts (confirmed in 214-test suite). Track with RLS-03/V2.4; do not treat passing Express tests as remediation of database visibility.

Security Advisor warnings remain tracked: verify exposed SECURITY DEFINER RPC authorization, narrow execution where appropriate, and enable suitable leaked-password protection before production. Do not revoke legitimate RPCs blindly.

## Reproduction and evidence references

- Photographer/client suite: test_rls_access.mjs; client extension commit 3f0a409376aaf5e527772e30133c0163b4aad4c9.
- Express reads: test_express_access.mjs; commit 78ba1468d4e04288af92a16c406d75d6beb50dd0.
- Rollback-only identity probes: test_identity_rollback.sql; commit 0c93468539f5c7cdc1b3d60feabd7c6b0cc007f1.
- Express negative PATCH suite: test_express_writes.mjs; final parser correction 469393d6e711d56464d1114a0c7e0e1cc5c16bde.
- Execution commands and precautions: README.md in this directory.

SQL simulated claims test PostgreSQL authorization, not token verification. HTTP negative writes are not rollback-only; run solely in the isolated synthetic V2 environment, with explicit opt-in and no concurrent application writes. Stop and inspect on any unexpected result; never rerun the seed as a reset.

## Remaining gates

EF.07.6g.7e testing and documentation are complete, not remediation. EF.07.6g.7f anonymous/public website publication lifecycle and genuine anonymous Data API/HTTP tests remain pending implementation; initial source and grant review completed. EF.07.6g.7g private gallery/Storage object access and EF.07.6g.7h consolidated verification remain outstanding. Also outstanding: fresh signup, expired/revoked JWT behaviour, broader mutation coverage, actual Stripe sandbox integration, resolution of production blockers, and final regression after architectural changes.

No production deployment or live payment approval is implied by this audit.


## EF.07.6g.7f.3 — rollback-only anonymous publication verification

Executed against LensFlow_V2 using test_public_rollback.sql (final script correction commit 246f02216d6ea5e3d98a102991c328c6c809044f). Five phases: both unpublished, A published, both unpublished, B published, both unpublished. Actual database role anon, simulated anonymous claims, no HTTP requests. Temporary portfolio metadata uses example.invalid URLs, not real Storage objects.

Results: 161 passing checks (35 exact public table ID checks, 85 private SELECT privilege denials, 20 public review RPC checks, 16 non-approved review visibility checks, five anonymous write grant checks), zero unexpected failures, plus four diagnostic probes reproducing RLS-05 and RLS-06 for both studios. Anonymous direct table reads expose published photographer user_id and approved review client_id/booking_id; restricted review RPC output does not expose those client/booking identifiers. These are open findings, not passing security checks. Phase passes: 29, 37, 29, 37, 29. First execution encountered JSON operator precedence error; corrected and rerun successfully. Independent before/after full-content fingerprints matched for all 24 application tables and storage.objects on both attempts; 76 application rows remained, zero Storage objects. Neither site was persistently published. No schema or policy changes.

Cumulative historical passing checks: 1,769 (1,608 prior + 161); eight known weakness probes across four findings (RLS-02, RLS-03, RLS-05, RLS-06), excluded from pass total. Genuine anonymous Data API and public Express HTTP lifecycle testing remain pending. SQL tests do not verify browser rendering, network gateway behaviour or actual asset access. Run only the entire SQL file against the isolated V2 fixture project, preserving its final ROLLBACK.
