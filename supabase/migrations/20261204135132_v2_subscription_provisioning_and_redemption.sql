-- V2.2.3: Free assignment and private invitation redemption.
begin;
create function subscriptions.ensure_free_assignment(p_photographer_id uuid)
returns uuid language plpgsql security invoker set search_path='' as $$
declare
 v_version uuid;
 v_assignment subscriptions.photographer_subscriptions%rowtype;
begin
 -- Shared tenant lock for subscription changes and future quota operations.
 perform 1 from public.photographer_profiles where photographer_id=p_photographer_id for update;
 if not found then raise exception 'PHOTOGRAPHER_REQUIRED'; end if;
 select * into v_assignment from subscriptions.photographer_subscriptions where photographer_id=p_photographer_id;
 if found then return v_assignment.subscription_id; end if;
 select plan_version_id into v_version from subscriptions.subscription_plan_versions
 where plan_code='free' and published_at is not null order by version_number desc limit 1;
 if v_version is null then raise exception 'FREE_PLAN_UNAVAILABLE'; end if;
 insert into subscriptions.photographer_subscriptions(photographer_id,plan_version_id,plan_code,assignment_source)
 values(p_photographer_id,v_version,'free','free') returning * into v_assignment;
 insert into subscriptions.subscription_events(photographer_id,subscription_id,operation_key,event_type,new_assignment,actor,reason)
 values(p_photographer_id,v_assignment.subscription_id,'initial-free:'||p_photographer_id::text,'assigned',to_jsonb(v_assignment),'system','Initial Free subscription');
 return v_assignment.subscription_id;
end;
$$;
revoke all on function subscriptions.ensure_free_assignment(uuid) from public,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION account_provisioning.complete_account()
 RETURNS profiles
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  uid uuid := auth.uid();
  identity_row auth.users%rowtype;
  intent account_provisioning.registration_intents%rowtype;
  result public.profiles%rowtype;
  slug_base text;
  photographer_key uuid;
begin
    IF session_security.is_application_session() IS DISTINCT FROM TRUE THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'APPLICATION_SESSION_REQUIRED';
    END IF;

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
      if result.role='photographer' then
        select photographer_id into photographer_key from public.photographer_profiles where user_id=uid;
        perform subscriptions.ensure_free_assignment(photographer_key);
      end if;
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
      values(uid,intent.business_name,coalesce(nullif(slug_base,''),'photographer')||'-'||uid::text,identity_row.email,false)
      returning photographer_id into photographer_key;
    perform subscriptions.ensure_free_assignment(photographer_key);
  else
    raise exception using errcode='P0001',message='ACCOUNT_SETUP_REQUIRED';
  end if;
  -- Successful intent is no longer needed; failure rolls everything back.
  delete from account_provisioning.registration_intents where user_id=uid;
  return result;
end;
$function$;

-- Backfill only missing assignments, in a stable tenant order.
do $$
declare p record;
begin
 for p in select photographer_id from public.photographer_profiles order by photographer_id loop
   perform subscriptions.ensure_free_assignment(p.photographer_id);
 end loop;
end;
$$;

-- Owner-only core. The caller must supply an identity derived from a trusted session,
-- never from request data. The private session-bound entry point below is the app boundary.
create function subscriptions.redeem_invite_for_identity(p_user_id uuid,p_code_digest bytea)
returns text language plpgsql security invoker set search_path='' as $$
declare
 v_identity auth.users%rowtype;
 v_photographer uuid;
 v_invite subscriptions.subscription_invites%rowtype;
 v_before subscriptions.photographer_subscriptions%rowtype;
 v_after subscriptions.photographer_subscriptions%rowtype;
 v_event uuid;
 v_time timestamptz;
begin
 if p_user_id is null or p_code_digest is null or octet_length(p_code_digest)<>32 then
   return 'invalid_invitation';
 end if;
 select * into v_identity from auth.users where id=p_user_id for update;
 if not found or v_identity.is_anonymous is distinct from false
    or v_identity.deleted_at is not null or v_identity.banned_until>now()
    or v_identity.email_confirmed_at is null or v_identity.email is null then
   return 'account_verification_required';
 end if;
 select pp.photographer_id into v_photographer from public.photographer_profiles pp
 join public.profiles p on p.user_id=pp.user_id
 where pp.user_id=p_user_id and p.role='photographer' for update of pp;
 if not found then return 'photographer_required'; end if;
 perform subscriptions.ensure_free_assignment(v_photographer);
 select * into v_before from subscriptions.photographer_subscriptions where photographer_id=v_photographer for update;
 select * into v_invite from subscriptions.subscription_invites where code_digest=p_code_digest for update;
 if not found then return 'invalid_invitation'; end if;
 if exists(select 1 from subscriptions.subscription_invite_redemptions where invite_id=v_invite.invite_id and photographer_id=v_photographer) then
   return 'already_redeemed';
 end if;
 v_time:=clock_timestamp();
 if v_invite.revoked_at is not null or v_invite.redeem_before<=v_time
    or (v_invite.recipient_email is not null and v_invite.recipient_email<>lower(trim(v_identity.email)))
    or not exists(select 1 from subscriptions.subscription_plan_versions where plan_version_id=v_invite.plan_version_id and plan_code=v_invite.plan_code and published_at is not null and published_at<=v_time)
    or (select count(*) from subscriptions.subscription_invite_redemptions where invite_id=v_invite.invite_id)>=v_invite.max_redemptions then
   return 'invalid_invitation';
 end if;
 -- Invitations are upgrades from Free only; never silently overwrite an existing grant.
 if v_before.assignment_source<>'free' or v_before.status<>'active' then
   return 'assignment_conflict';
 end if;
 update subscriptions.photographer_subscriptions set
   plan_version_id=v_invite.plan_version_id,plan_code=v_invite.plan_code,
   assignment_source=v_invite.assignment_source,status='active',effective_from=v_time,
   expires_at=case when v_invite.grant_duration_days is null then null else v_time+make_interval(days=>v_invite.grant_duration_days) end,
   granted_by=v_invite.created_by::text,grant_reason=v_invite.grant_reason,updated_at=v_time
 where subscription_id=v_before.subscription_id returning * into v_after;
 insert into subscriptions.subscription_events(photographer_id,subscription_id,operation_key,event_type,previous_assignment,new_assignment,actor,reason)
 values(v_photographer,v_after.subscription_id,'invite:'||v_invite.invite_id::text||':'||v_photographer::text,'changed',to_jsonb(v_before),to_jsonb(v_after),p_user_id::text,'Invitation redemption')
 returning event_id into v_event;
 insert into subscriptions.subscription_invite_redemptions(invite_id,photographer_id,subscription_event_id,redeemed_at)
 values(v_invite.invite_id,v_photographer,v_event,v_time);
 return 'redeemed';
end;
$$;
revoke all on function subscriptions.redeem_invite_for_identity(uuid,bytea) from public,anon,authenticated,service_role;

create function subscriptions.redeem_invitation(p_code_digest bytea)
returns text language plpgsql security definer set search_path='' as $$
begin
 if auth.uid() is null or session_security.is_application_session() is distinct from true then
   raise exception using errcode='42501',message='APPLICATION_SESSION_REQUIRED';
 end if;
 return subscriptions.redeem_invite_for_identity(auth.uid(),p_code_digest);
end;
$$;
revoke all on function subscriptions.redeem_invitation(bytea) from public,anon,authenticated,service_role;
-- No public RPC or API exposure until V2.2.7. All mutations remain private.
commit;
