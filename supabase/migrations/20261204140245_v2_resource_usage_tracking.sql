-- V2.2.6: read-only resource usage projection and provider-neutral storage contract.
begin;
create function subscriptions.usage_metric(p_used bigint,p_limit bigint)
returns jsonb language plpgsql immutable security invoker set search_path='' as $$
declare v_percent numeric; v_status text;
begin
 if p_limit is null or p_limit<0 or (p_used is not null and p_used<0) then
   raise exception 'INVALID_USAGE_METRIC';
 end if;
 if p_used is null then
   return jsonb_build_object('used',null,'limit',p_limit,'remaining',null,'utilisation_percent',null,'status','unknown');
 end if;
 v_percent:=case when p_limit=0 then null else round(p_used::numeric*100/p_limit,2) end;
 v_status:=case when p_used>p_limit then 'over_limit'
                when p_used=p_limit then 'at_limit'
                when p_used::numeric*100>=p_limit::numeric*80 then 'approaching_limit'
                else 'available' end;
 return jsonb_build_object('used',p_used,'limit',p_limit,'remaining',greatest(p_limit-p_used,0),'utilisation_percent',v_percent,'status',v_status);
end;
$$;
revoke all on function subscriptions.usage_metric(bigint,bigint) from public,anon,authenticated,service_role;

-- Provider-neutral contract only. V2.3 replaces this function with a verified
-- inventory + reservation projection. Unknown usage must never imply zero.
create function subscriptions.storage_usage_snapshot(p_photographer_id uuid)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
begin
 if p_photographer_id is null or not exists(select 1 from public.photographer_profiles where photographer_id=p_photographer_id) then
   raise exception using errcode='42501',message='PHOTOGRAPHER_REQUIRED';
 end if;
 return jsonb_build_object('measurement_status','unmeasured','committed_bytes',null,'reserved_bytes',null,'measured_at',null,'provider',null);
end;
$$;
revoke all on function subscriptions.storage_usage_snapshot(uuid) from public,anon,authenticated,service_role;

-- STABLE supplies a consistent statement snapshot of counters, assignments
-- and booking events; this is a reporting operation, not a quota reservation.
create function subscriptions.resource_usage_summary(p_photographer_id uuid)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
 v_entitlements jsonb;
 v_limits jsonb;
 v_usage subscriptions.resource_usage%rowtype;
 v_now timestamptz:=statement_timestamp();
 v_month date:=date_trunc('month',v_now at time zone 'UTC')::date;
 v_bookings bigint;
 v_storage jsonb;
 v_storage_used bigint;
 v_resources jsonb;
begin
 v_entitlements:=subscriptions.resolve_entitlements(p_photographer_id);
 v_limits:=v_entitlements->'quotas';
 select * into v_usage from subscriptions.resource_usage where photographer_id=p_photographer_id;
 if not found then raise exception 'RESOURCE_USAGE_UNAVAILABLE'; end if;
 select count(*) into v_bookings from subscriptions.booking_usage_events
 where photographer_id=p_photographer_id and usage_month=v_month;
 v_storage:=subscriptions.storage_usage_snapshot(p_photographer_id);
 if v_storage->>'measurement_status'='verified'
    and v_storage->>'committed_bytes' is not null
    and v_storage->>'reserved_bytes' is not null then
   if (v_storage->>'committed_bytes')::bigint<0 or (v_storage->>'reserved_bytes')::bigint<0 then
     raise exception 'INVALID_STORAGE_USAGE';
   end if;
   v_storage_used:=(v_storage->>'committed_bytes')::bigint+(v_storage->>'reserved_bytes')::bigint;
 end if;
 v_resources:=jsonb_build_object(
 'active_clients',subscriptions.usage_metric(v_usage.active_clients,(v_limits->>'active_clients')::bigint),
 'active_services',subscriptions.usage_metric(v_usage.active_services,(v_limits->>'active_services')::bigint),
 'active_galleries',subscriptions.usage_metric(v_usage.active_galleries,(v_limits->>'active_galleries')::bigint),
 'portfolio_items',subscriptions.usage_metric(v_usage.portfolio_items,(v_limits->>'portfolio_items')::bigint),
 'monthly_bookings',subscriptions.usage_metric(v_bookings,(v_limits->>'monthly_bookings')::bigint)
    ||jsonb_build_object('period_start',v_month,'resets_at',((v_month+interval '1 month') at time zone 'UTC')),
 'storage_bytes',subscriptions.usage_metric(v_storage_used,(v_limits->>'storage_bytes')::bigint)||v_storage
 );
 return jsonb_build_object('photographer_id',p_photographer_id,'as_of',v_now,
 'plan_code',v_entitlements->>'plan_code','assignment_source',v_entitlements->>'assignment_source',
 'resolution_reason',v_entitlements->>'resolution_reason','resources',v_resources);
end;
$$;
revoke all on function subscriptions.resource_usage_summary(uuid) from public,anon,authenticated,service_role;

create function subscriptions.my_resource_usage_summary()
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_photographer uuid;
begin
 if auth.uid() is null or session_security.is_application_session() is distinct from true then
   raise exception using errcode='42501',message='APPLICATION_SESSION_REQUIRED';
 end if;
 select pp.photographer_id into v_photographer from public.photographer_profiles pp
 join public.profiles p on p.user_id=pp.user_id where pp.user_id=auth.uid() and p.role='photographer';
 if not found then raise exception using errcode='42501',message='PHOTOGRAPHER_REQUIRED'; end if;
 return subscriptions.resource_usage_summary(v_photographer);
end;
$$;
revoke all on function subscriptions.my_resource_usage_summary() from public,anon,authenticated,service_role;

-- Internal reconciliation report: compare stored stock counters with actual rows.
-- No automatic correction: operators investigate drift before repairing it.
create function subscriptions.resource_usage_reconciliation(p_photographer_id uuid)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare v_usage subscriptions.resource_usage%rowtype; v_actual jsonb; v_recorded jsonb;
begin
 select * into v_usage from subscriptions.resource_usage where photographer_id=p_photographer_id;
 if not found then raise exception 'RESOURCE_USAGE_UNAVAILABLE'; end if;
 v_actual:=jsonb_build_object(
 'active_clients',(select count(*) from public.clients where photographer_id=p_photographer_id),
 'active_services',(select count(*) from public.services where photographer_id=p_photographer_id and is_active),
 'active_galleries',(select count(*) from public.galleries where photographer_id=p_photographer_id),
 'portfolio_items',(select count(*) from public.portfolio_items where photographer_id=p_photographer_id));
 v_recorded:=jsonb_build_object('active_clients',v_usage.active_clients,'active_services',v_usage.active_services,
 'active_galleries',v_usage.active_galleries,'portfolio_items',v_usage.portfolio_items);
 return jsonb_build_object('photographer_id',p_photographer_id,'recorded',v_recorded,'actual',v_actual,'matches',v_actual=v_recorded);
end;
$$;
revoke all on function subscriptions.resource_usage_reconciliation(uuid) from public,anon,authenticated,service_role;
commit;
