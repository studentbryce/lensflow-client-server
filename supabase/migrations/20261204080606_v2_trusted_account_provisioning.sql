-- V2.1.2: immutable initial registration request, atomic self-provisioning.
-- Public signup permits either ordinary role. A request is not a granted role.
-- Never expose account_provisioning in PostgREST's exposed schemas.
-- Existing accounts are preserved; legacy incomplete accounts require reviewed recovery.
create schema account_provisioning;
revoke all on schema account_provisioning from public, anon, authenticated;
grant usage on schema account_provisioning to authenticated;

create table account_provisioning.registration_intents (
  user_id uuid primary key references auth.users(id) on delete cascade,
  requested_role public.user_role not null check (requested_role in ('client','photographer')),
  signup_email text not null check (char_length(signup_email) between 1 and 255),
  first_name text not null check (char_length(first_name) between 1 and 100),
  last_name text not null check (char_length(last_name) between 1 and 100),
  business_name text check (char_length(business_name) between 1 and 150),
  photographer_id uuid,
  captured_at timestamptz not null default now(),
  check ((requested_role='client' and photographer_id is not null and business_name is null)
      or (requested_role='photographer' and photographer_id is null and business_name is not null))
);
alter table account_provisioning.registration_intents enable row level security;
revoke all on account_provisioning.registration_intents from public, anon, authenticated;

-- Capture once at Auth identity creation, not from later editable metadata.
-- Invalid/absent requests create no intent; Auth identities outside the public
-- registration flow (including admin-created fixtures) can still be created.
create function account_provisioning.capture_registration_intent()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  m jsonb := new.raw_user_meta_data;
  requested text := m->>'signup_type';
  first_name_value text := btrim(m->>'first_name');
  last_name_value text := btrim(m->>'last_name');
  business_value text := btrim(m->>'business_name');
  photographer_value uuid;
begin
  if new.is_anonymous is distinct from false or new.email is null
    or new.raw_app_meta_data->>'provider' is distinct from 'email'
    or requested is null or requested not in ('client','photographer')
    or jsonb_typeof(m->'first_name') is distinct from 'string'
    or jsonb_typeof(m->'last_name') is distinct from 'string'
    or char_length(first_name_value) not between 1 and 100
    or char_length(last_name_value) not between 1 and 100 then
    return new;
  end if;
  if requested='client' then
    if jsonb_typeof(m->'photographer_id') is distinct from 'string'
      or (m->>'photographer_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      return new;
    end if;
    photographer_value := (m->>'photographer_id')::uuid;
    business_value := null;
  else
    if jsonb_typeof(m->'business_name') is distinct from 'string'
      or char_length(business_value) not between 1 and 150 then
      return new;
    end if;
  end if;
  insert into account_provisioning.registration_intents
    (user_id,requested_role,signup_email,first_name,last_name,business_name,photographer_id)
    values (new.id,requested::public.user_role,lower(new.email),first_name_value,last_name_value,business_value,photographer_value);
  return new;
end;
$$;
revoke all on function account_provisioning.capture_registration_intent() from public, anon, authenticated;
create trigger lensflow_capture_registration_intent
after insert on auth.users for each row execute function account_provisioning.capture_registration_intent();

-- Private worker is the only privileged provisioning operation. No user id,
-- role, email, affiliation, plan, or other arguments can be supplied by callers.
create function account_provisioning.complete_account()
returns public.profiles language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  identity_row auth.users%rowtype;
  intent account_provisioning.registration_intents%rowtype;
  result public.profiles%rowtype;
  slug_base text;
begin
  if uid is null then raise exception using errcode='42501',message='Authentication required'; end if;
  -- Lock the Auth row to serialize initial provisioning and email changes.
  select * into identity_row from auth.users where id=uid for update;
  if not found or identity_row.is_anonymous is distinct from false
    or identity_row.deleted_at is not null
    or identity_row.banned_until > now()
    or identity_row.email_confirmed_at is null
    or identity_row.email is null then
    raise exception using errcode='P0001',message='ACCOUNT_VERIFICATION_REQUIRED';
  end if;

  select * into result from public.profiles where user_id=uid for update;
  if found then
    if (result.role='client' and exists(select 1 from public.clients where user_id=uid)
        and not exists(select 1 from public.photographer_profiles where user_id=uid))
      or (result.role='photographer' and exists(select 1 from public.photographer_profiles where user_id=uid)
        and not exists(select 1 from public.clients where user_id=uid)) then
      return result;
    end if;
    raise exception using errcode='P0001',message='ACCOUNT_SETUP_REQUIRED';
  end if;

  select * into intent from account_provisioning.registration_intents where user_id=uid;
  if not found or intent.signup_email is distinct from lower(identity_row.email) then
    raise exception using errcode='P0001',message='ACCOUNT_SETUP_REQUIRED';
  end if;
  if intent.requested_role='client' then
    -- Lock the selected photographer through the transaction, so concurrent
    -- unpublication cannot invalidate the eligibility check before creation.
    perform 1 from public.photographer_profiles pp
      join public.profiles p on p.user_id=pp.user_id
      where pp.photographer_id=intent.photographer_id and pp.published and p.role='photographer'
      for share of pp,p;
    if not found then raise exception using errcode='P0001',message='PHOTOGRAPHER_UNAVAILABLE'; end if;
  end if;

  insert into public.profiles(user_id,role,first_name,last_name,email)
    values(uid,intent.requested_role,intent.first_name,intent.last_name,identity_row.email)
    returning * into result;
  if intent.requested_role='client' then
    insert into public.clients(user_id,photographer_id) values(uid,intent.photographer_id);
  elsif intent.requested_role='photographer' then
    slug_base := trim(both '-' from left(regexp_replace(lower(intent.business_name),'[^a-z0-9]+','-','g'),60));
    insert into public.photographer_profiles(user_id,business_name,slug,email,published)
      values(uid,intent.business_name,coalesce(nullif(slug_base,''),'photographer')||'-'||uid::text,identity_row.email,false);
  else
    raise exception using errcode='P0001',message='ACCOUNT_SETUP_REQUIRED';
  end if;
  -- Successful intent is no longer needed; failure rolls everything back.
  delete from account_provisioning.registration_intents where user_id=uid;
  return result;
end;
$$;
revoke all on function account_provisioning.complete_account() from public, anon, authenticated;
grant execute on function account_provisioning.complete_account() to authenticated;

-- Only an invoker wrapper is exposed. Direct RPC calls enforce exactly the
-- same database checks as calls made via Express. No new backend secret key.
create function public.complete_account_signup()
returns public.profiles language sql security invoker set search_path = ''
as $$ select account_provisioning.complete_account(); $$;
revoke all on function public.complete_account_signup() from public, anon, authenticated;
grant execute on function public.complete_account_signup() to authenticated;

drop policy "Users can create their own profile" on public.profiles;
drop policy "Clients can create their own client record" on public.clients;
drop policy "Photographers can create their own profile" on public.photographer_profiles;
revoke insert on public.profiles, public.clients, public.photographer_profiles from public, anon, authenticated;

-- Fail deployment if an effective column-level INSERT grant remains.
do $$
declare t text;
begin
  foreach t in array array['public.profiles','public.clients','public.photographer_profiles'] loop
    if has_any_column_privilege('authenticated',t,'INSERT') or has_any_column_privilege('anon',t,'INSERT') then
      raise exception 'Unexpected effective identity INSERT grant on %',t;
    end if;
  end loop;
end;
$$;
