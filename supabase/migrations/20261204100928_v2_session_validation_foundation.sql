-- V2.1.5b.3: session validation foundation only.
-- Keep session_security outside the Data API exposed schemas.
-- No changes to existing policies, Auth records or application access in this migration.
create schema session_security;
revoke all on schema session_security from public, anon, authenticated;
grant usage on schema session_security to authenticated;

-- JWT claims are supplied by the authenticated Supabase gateway, not by RPC
-- arguments. This is not a standalone JWT signature verifier.
-- Password is the approved primary authentication method for LensFlow V2.
-- OTP-only sessions (including recovery and email confirmation) are not
-- ordinary application sessions. Do not equate all OTP sessions with recovery.
create function session_security.is_application_session()
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  claims jsonb;
  uid uuid;
  sid uuid;
begin
  claims := auth.jwt();
  uid := auth.uid();
  if uid is null or claims is null
      or claims->>'role' is distinct from 'authenticated'
      or claims->>'sub' is distinct from uid::text
      or claims->'is_anonymous' is distinct from 'false'::jsonb
      or jsonb_typeof(claims->'session_id') is distinct from 'string'
      or (claims->>'session_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      or jsonb_typeof(claims->'exp') is distinct from 'number' then
    return false;
  end if;
  if (claims->>'exp')::numeric <= extract(epoch from statement_timestamp()) then
    return false;
  end if;
  sid := (claims->>'session_id')::uuid;
  return exists (
    select 1
    from auth.sessions s
    join auth.users u on u.id = s.user_id
    where s.id = sid and s.user_id = uid
      and u.is_anonymous is false
      and u.deleted_at is null
      and u.email is not null
      and u.email_confirmed_at is not null
      and (u.banned_until is null or u.banned_until <= statement_timestamp())
      and (s.not_after is null or s.not_after > statement_timestamp())
      and s.oauth_client_id is null
      and exists (
        select 1 from auth.mfa_amr_claims a
        where a.session_id = s.id and a.authentication_method = 'password'
      )
      -- Require a live refresh record as well as session existence.
      -- Historical revoked refresh records do not invalidate a rotated session.
      and exists (
        select 1 from auth.refresh_tokens r
        where r.session_id = s.id and r.revoked is false
      )
  );
exception
  when invalid_text_representation or numeric_value_out_of_range then
    return false;
end;
$$;
revoke all on function session_security.is_application_session() from public, anon, authenticated;
grant execute on function session_security.is_application_session() to authenticated;

-- No input arguments and no privileged Auth information returned.
create function public.is_application_session()
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$ select session_security.is_application_session(); $$;
revoke all on function public.is_application_session() from public, anon, authenticated;
grant execute on function public.is_application_session() to authenticated;

-- Guard against accidental privilege expansion.
do $$
begin
  if has_function_privilege('anon','public.is_application_session()','EXECUTE')
    or has_function_privilege('anon','session_security.is_application_session()','EXECUTE')
    or has_schema_privilege('anon','session_security','USAGE')
    or not has_function_privilege('authenticated','public.is_application_session()','EXECUTE')
    or has_table_privilege('authenticated','auth.users','SELECT')
    or has_table_privilege('authenticated','auth.sessions','SELECT')
    or has_table_privilege('authenticated','auth.mfa_amr_claims','SELECT')
    or has_table_privilege('authenticated','auth.refresh_tokens','SELECT') then
    raise exception 'Unexpected session validation privileges';
  end if;
end;
$$;
