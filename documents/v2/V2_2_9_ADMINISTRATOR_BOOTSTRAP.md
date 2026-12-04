# V2.2.9 — First platform administrator (V2 only)

The administrator portal is at /admin. It uses the existing Supabase Auth password session, private administrator membership and TOTP MFA. No public administrator registration exists. Do not promote a photographer or client account. Do not use V1, production credentials or shared test-account passwords.

## Initial setup (trusted operator)

1. Open the LensFlow_V2 project (dlkgkjhshybzhydfarhg) in the Supabase dashboard. In Authentication > Users, create a new dedicated administrator email/password identity using an address you control. Verify ownership and confirm the email as appropriate for this operator-created account. Do not create a public.profiles record or supply photographer/client signup metadata. Keep the unique password in your password manager; never commit it.
2. Copy the newly created Auth user UUID from the dashboard. In the V2 SQL Editor run the following transaction with the UUID and matching email replaced. This is an operator-only action, not a migration or an application API. The checks reject ordinary application profiles and pending registration intents. The first bootstrap is intentionally limited to a project with no administrator membership records.

```sql
begin;
do $$
declare
  target uuid := '00000000-0000-0000-0000-000000000000';
  expected_email text := 'replace-with-your-dedicated-admin-email';
begin
  lock table subscriptions.platform_administrators in share row exclusive mode;
  if exists(select 1 from subscriptions.platform_administrators) then
    raise exception 'Initial administrator bootstrap already performed';
  end if;
  perform 1 from auth.users
    where id=target and lower(email)=lower(expected_email)
      and email_confirmed_at is not null and is_anonymous is false
      and deleted_at is null and (banned_until is null or banned_until<=now())
    for update;
  if not found then raise exception 'Verified dedicated Auth identity required'; end if;
  if exists(select 1 from public.profiles where user_id=target)
    or exists(select 1 from public.photographer_profiles where user_id=target)
    or exists(select 1 from public.clients where user_id=target)
    or exists(select 1 from account_provisioning.registration_intents where user_id=target)
  then raise exception 'Ordinary application identities cannot be bootstrapped'; end if;
  insert into subscriptions.platform_administrators(user_id,granted_by,grant_reason)
    values(target,'trusted operator','Initial V2 administrator');
  insert into subscriptions.administrator_events(operation_key,actor_kind,event_type,target_id,reason)
    values('bootstrap:'||target::text,'operator','administrator_granted',target,'Initial V2 administrator');
end $$;
commit;
```

3. Start the normal V2 Express and React servers. Open /admin in a signed-out browser. Sign in with the dedicated credentials, choose Set up authenticator, enter the displayed setup key in a TOTP authenticator, then enter the six-digit code. The portal checks server-confirmed administrator identity and MFA before mounting the management interface. On future logins select the enrolled authenticator and verify a fresh code.
4. Confirm the dashboard, photographer list, usage, plan catalogue and activity log load. Use synthetic fixtures for assignment/invitation testing. Do not use real customer accounts. Revoke temporary grants to return the fixture accounts to Free.

## Notes
- Ordinary account provisioning may report setup required for a dedicated identity; /admin deliberately uses independent membership checks and does not require a photographer/client profile.
- Existing database API requires MFA for administrative mutations; the portal additionally requires MFA before showing management screens. Read RPCs retain V2.2.7's membership-only policy. 
- Manual TOTP setup key is displayed only in component memory. Do not copy it into logs or screenshots. Interrupted enrolment may leave an unverified factor requiring trusted operator cleanup.
- Dashboard counts and search are page-scoped (50 records); not platform-wide analytics. No payments, private gallery contents, messages or invoices are exposed. 
- Administrator recovery, additional administrator membership management and production operational procedures require separate operator review.
- Existing V2.1 smoke scripts assume an exact four-user fixture inventory; do not run them unchanged after adding a dedicated administrator. Update fixture inventory expectations in V2.2.10 if needed.
