-- V2.2.4: central read-only effective entitlement resolution.
begin;
create function subscriptions.resolve_entitlements(p_photographer_id uuid)
returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
 v_assignment subscriptions.photographer_subscriptions%rowtype;
 v_version subscriptions.subscription_plan_versions%rowtype;
 v_now timestamptz := clock_timestamp();
 v_reason text := 'assigned';
 v_source text := 'free';
 v_expiry timestamptz;
 v_quotas jsonb;
 v_features jsonb;
 v_quota_count bigint;
 v_feature_count bigint;
begin
 if p_photographer_id is null or not exists (
   select 1 from public.photographer_profiles pp
   join public.profiles p on p.user_id=pp.user_id
   where pp.photographer_id=p_photographer_id and p.role='photographer'
 ) then raise exception using errcode='42501',message='PHOTOGRAPHER_REQUIRED'; end if;

 select * into v_assignment from subscriptions.photographer_subscriptions
 where photographer_id=p_photographer_id;
 if not found then v_reason:='missing_assignment';
 elsif v_assignment.status='revoked' then v_reason:='revoked';
 elsif v_assignment.status='expired' then v_reason:='expired';
 elsif v_assignment.effective_from>v_now then v_reason:='not_yet_effective';
 elsif v_assignment.expires_at is not null and v_assignment.expires_at<=v_now then v_reason:='expired';
 elsif v_assignment.assignment_source='paid' then v_reason:='billing_not_enabled';
 else
   select * into v_version from subscriptions.subscription_plan_versions
   where plan_version_id=v_assignment.plan_version_id and plan_code=v_assignment.plan_code
     and published_at is not null and published_at<=v_now;
   if not found then v_reason:='invalid_plan_version';
   else
     v_source:=v_assignment.assignment_source;
     v_expiry:=v_assignment.expires_at;
   end if;
 end if;

 if v_reason<>'assigned' then
   select * into v_version from subscriptions.subscription_plan_versions
   where plan_code='free' and published_at is not null and published_at<=v_now
   order by version_number desc limit 1;
   if not found then raise exception 'FREE_PLAN_UNAVAILABLE'; end if;
 end if;
 select coalesce(jsonb_object_agg(entitlement_key,quota_value) filter(where quota_value is not null),'{}'::jsonb),
        coalesce(jsonb_object_agg(entitlement_key,feature_enabled) filter(where feature_enabled is not null),'{}'::jsonb),
        count(*) filter(where quota_value is not null),count(*) filter(where feature_enabled is not null)
 into v_quotas,v_features,v_quota_count,v_feature_count
 from subscriptions.plan_entitlements where plan_version_id=v_version.plan_version_id;
 -- The V2.2 catalogue has exactly six known quota keys and fourteen known flags.
 -- Reject incomplete catalogues rather than granting unknown/unbounded entitlements.
 if v_quota_count<>6 or v_feature_count<>14 then raise exception 'ENTITLEMENT_CATALOGUE_INCOMPLETE'; end if;
 return jsonb_build_object(
   'photographer_id',p_photographer_id,
   'plan_code',v_version.plan_code,
   'plan_version_id',v_version.plan_version_id,
   'version_number',v_version.version_number,
   'assignment_source',v_source,
   'resolution_reason',v_reason,
   'expires_at',v_expiry,
   'billing_required',v_source='paid',
   'quotas',v_quotas,
   'features',v_features
 );
end;
$$;
revoke all on function subscriptions.resolve_entitlements(uuid) from public,anon,authenticated,service_role;

create function subscriptions.feature_enabled(p_photographer_id uuid,p_entitlement_key text)
returns boolean language sql security invoker set search_path='' as $$
 select coalesce((subscriptions.resolve_entitlements(p_photographer_id)->'features'->>p_entitlement_key)::boolean,false);
$$;
revoke all on function subscriptions.feature_enabled(uuid,text) from public,anon,authenticated,service_role;

create function subscriptions.quota_limit(p_photographer_id uuid,p_entitlement_key text)
returns bigint language plpgsql security invoker set search_path='' as $$
declare v_limit bigint;
begin
 v_limit:=(subscriptions.resolve_entitlements(p_photographer_id)->'quotas'->>p_entitlement_key)::bigint;
 if v_limit is null then raise exception 'UNKNOWN_QUOTA'; end if;
 return v_limit;
end;
$$;
revoke all on function subscriptions.quota_limit(uuid,text) from public,anon,authenticated,service_role;

-- Future API wrapper can call this private session-bound projection.
-- No external execute grants or schema exposure in this checkpoint.
create function subscriptions.resolve_my_entitlements()
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_photographer uuid;
begin
 if auth.uid() is null or session_security.is_application_session() is distinct from true then
   raise exception using errcode='42501',message='APPLICATION_SESSION_REQUIRED';
 end if;
 select pp.photographer_id into v_photographer from public.photographer_profiles pp
 join public.profiles p on p.user_id=pp.user_id
 where pp.user_id=auth.uid() and p.role='photographer';
 if not found then raise exception using errcode='42501',message='PHOTOGRAPHER_REQUIRED'; end if;
 return subscriptions.resolve_entitlements(v_photographer);
end;
$$;
revoke all on function subscriptions.resolve_my_entitlements() from public,anon,authenticated,service_role;
commit;
