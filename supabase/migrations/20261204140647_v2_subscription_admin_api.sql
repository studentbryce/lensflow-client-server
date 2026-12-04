-- V2.2.7: authenticated subscription RPCs and administrator operations.
begin;
grant usage on schema subscriptions to authenticated;
grant execute on function subscriptions.resolve_my_entitlements(), subscriptions.my_resource_usage_summary(), subscriptions.redeem_invitation(bytea) to authenticated;

create function public.my_subscription_entitlements() returns jsonb language sql security invoker set search_path='' as $$ select subscriptions.resolve_my_entitlements(); $$;
create function public.my_subscription_usage() returns jsonb language sql security invoker set search_path='' as $$ select subscriptions.my_resource_usage_summary(); $$;
create function public.redeem_subscription_invitation(p_code_digest bytea) returns text language sql security invoker set search_path='' as $$ select subscriptions.redeem_invitation(p_code_digest); $$;

-- Only this checked private worker may perform platform administration.
create function subscriptions.admin_operation(p_action text,p_args jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 v_actor uuid:=auth.uid();
 v_id uuid;
 v_key text;
 v_reason text;
 v_source text;
 v_plan text;
 v_version uuid;
 v_before subscriptions.photographer_subscriptions%rowtype;
 v_after subscriptions.photographer_subscriptions%rowtype;
 v_invite subscriptions.subscription_invites%rowtype;
 v_result jsonb;
 v_now timestamptz;
 v_limit integer;
 v_offset integer;
 v_email text;
 v_days integer;
 v_deadline timestamptz;
begin
 if v_actor is null or session_security.is_application_session() is distinct from true then
   raise exception using errcode='42501',message='APPLICATION_SESSION_REQUIRED';
 end if;
 if not exists(select 1 from subscriptions.platform_administrators where user_id=v_actor and revoked_at is null) then
   raise exception using errcode='42501',message='ADMINISTRATOR_REQUIRED';
 end if;
 -- Keep membership valid for the entire transaction.
 perform 1 from subscriptions.platform_administrators where user_id=v_actor and revoked_at is null for share;
 if not found then raise exception using errcode='42501',message='ADMINISTRATOR_REQUIRED'; end if;
 if p_args is null or jsonb_typeof(p_args)<>'object' then raise exception 'INVALID_REQUEST'; end if;
 if p_action='identity' then return jsonb_build_object('user_id',v_actor,'administrator',true,'mfa_verified',coalesce(auth.jwt()->>'aal'='aal2',false)); end if;
 if p_action in ('photographers','invitations','activity') then
   v_limit:=coalesce((p_args->>'limit')::integer,50); v_offset:=coalesce((p_args->>'offset')::integer,0);
   if v_limit not between 1 and 100 or v_offset<0 or v_offset>100000 then raise exception 'INVALID_REQUEST'; end if;
   if p_action='photographers' then
     select coalesce(jsonb_agg(to_jsonb(q)),'[]'::jsonb) into v_result from (
       select pp.photographer_id,pp.business_name,pp.email,subscriptions.resolve_entitlements(pp.photographer_id) as entitlements
       from public.photographer_profiles pp join public.profiles pr on pr.user_id=pp.user_id and pr.role='photographer'
       order by pp.photographer_id limit v_limit offset v_offset) q;
   elsif p_action='invitations' then
     select coalesce(jsonb_agg(to_jsonb(q)),'[]'::jsonb) into v_result from (
       select i.invite_id,i.label,i.plan_code,i.assignment_source,i.recipient_email,i.max_redemptions,i.grant_duration_days,i.redeem_before,i.revoked_at,i.created_at,
       (select count(*) from subscriptions.subscription_invite_redemptions r where r.invite_id=i.invite_id) as redemptions
       from subscriptions.subscription_invites i order by i.created_at desc,i.invite_id limit v_limit offset v_offset) q;
   else
     select coalesce(jsonb_agg(to_jsonb(q)),'[]'::jsonb) into v_result from (
       select event_id,actor_user_id,actor_kind,event_type,target_id,reason,created_at from subscriptions.administrator_events order by created_at desc,event_id limit v_limit offset v_offset) q;
   end if;
   return v_result;
 elsif p_action='plans' then
   select coalesce(jsonb_agg(to_jsonb(q)),'[]'::jsonb) into v_result from (
     select p.plan_code,p.display_name,v.plan_version_id,v.version_number,
     (select jsonb_object_agg(e.entitlement_key,coalesce(to_jsonb(e.quota_value),to_jsonb(e.feature_enabled))) from subscriptions.plan_entitlements e where e.plan_version_id=v.plan_version_id) entitlements
     from subscriptions.subscription_plans p join lateral (
       select * from subscriptions.subscription_plan_versions where plan_code=p.plan_code and published_at<=clock_timestamp() order by version_number desc limit 1
     ) v on true where p.is_available order by p.plan_code) q;
   return v_result;
 elsif p_action='photographer_usage' then
   return subscriptions.resource_usage_summary((p_args->>'photographer_id')::uuid);
 end if;
 if p_action not in ('assign','revoke_assignment','create_invite','revoke_invite') or p_action is null then raise exception 'INVALID_REQUEST'; end if;
 if auth.jwt()->>'aal' is distinct from 'aal2' then raise exception using errcode='42501',message='ADMIN_MFA_REQUIRED'; end if;
 v_key:=p_args->>'operation_key'; v_reason:=trim(p_args->>'reason');
 if v_key is null or v_key !~ '^[0-9a-fA-F-]{36}$' or (v_key::uuid)::text is null or v_reason is null or length(v_reason) not between 1 and 500 then raise exception 'INVALID_REQUEST'; end if;
 v_key:=(v_key::uuid)::text;
 -- Reserve the idempotency key transactionally; duplicates never repeat writes.
 if exists(select 1 from subscriptions.administrator_events where operation_key='admin:'||v_key) then raise exception 'OPERATION_ALREADY_APPLIED'; end if;
 v_now:=clock_timestamp();
 if p_action in ('assign','revoke_assignment') then
   v_id:=(p_args->>'photographer_id')::uuid;
   perform subscriptions.ensure_free_assignment(v_id);
   select * into v_before from subscriptions.photographer_subscriptions where photographer_id=v_id for update;
   if v_before.assignment_source='paid' then raise exception 'PAID_ASSIGNMENT_CONFLICT'; end if;
   if p_action='assign' then
     v_source:=p_args->>'assignment_source'; v_plan:=p_args->>'plan_code'; v_days:=(p_args->>'grant_duration_days')::integer;
     if v_source is null or v_source not in ('complimentary','grandfathered','uat','synthetic') or v_plan is null or v_plan not in ('starter','professional','studio') or (v_days is not null and v_days not between 1 and 3650) then raise exception 'INVALID_REQUEST'; end if;
   else
     v_source:='free'; v_plan:='free'; v_days:=null;
   end if;
   select v.plan_version_id into v_version from subscriptions.subscription_plan_versions v join subscriptions.subscription_plans p using(plan_code)
   where v.plan_code=v_plan and v.published_at<=v_now and p.is_available order by v.version_number desc limit 1;
   if not found then raise exception 'INVALID_PLAN'; end if;
   update subscriptions.photographer_subscriptions set plan_version_id=v_version,plan_code=v_plan,assignment_source=v_source,status='active',effective_from=v_now,
     expires_at=case when v_days is null then null else v_now+make_interval(days=>v_days) end,
     granted_by=case when v_source='free' then null else v_actor::text end,grant_reason=case when v_source='free' then null else v_reason end,updated_at=v_now
   where subscription_id=v_before.subscription_id returning * into v_after;
   insert into subscriptions.subscription_events(photographer_id,subscription_id,operation_key,event_type,previous_assignment,new_assignment,actor,reason)
   values(v_id,v_after.subscription_id,'admin:'||v_key,case when p_action='assign' then 'changed' else 'revoked' end,to_jsonb(v_before),to_jsonb(v_after),v_actor::text,v_reason);
   v_result:=subscriptions.resolve_entitlements(v_id);
 elsif p_action='create_invite' then
   v_plan:=p_args->>'plan_code'; v_source:=p_args->>'assignment_source'; v_days:=(p_args->>'grant_duration_days')::integer;
   v_limit:=coalesce((p_args->>'max_redemptions')::integer,1); v_deadline:=(p_args->>'redeem_before')::timestamptz; v_email:=nullif(lower(trim(p_args->>'recipient_email')),'');
   if v_plan is null or v_plan not in ('starter','professional','studio') or v_source is null or v_source not in ('complimentary','grandfathered','uat','synthetic')
    or v_limit not between 1 and 1000 or (v_days is not null and v_days not between 1 and 3650)
    or v_deadline is null or v_deadline<=v_now or v_deadline>v_now+interval '365 days'
    or (v_email is not null and (length(v_email)>254 or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+$'))
    or p_args->>'label' is null or length(trim(p_args->>'label')) not between 1 and 120
    or p_args->>'code_digest_hex' is null or p_args->>'code_digest_hex' !~ '^[0-9a-f]{64}$' then raise exception 'INVALID_REQUEST'; end if;
   select v.plan_version_id into v_version from subscriptions.subscription_plan_versions v join subscriptions.subscription_plans p using(plan_code)
     where v.plan_code=v_plan and v.published_at<=v_now and p.is_available order by v.version_number desc limit 1;
   if not found then raise exception 'INVALID_PLAN'; end if;
   insert into subscriptions.subscription_invites(code_digest,label,plan_version_id,plan_code,assignment_source,recipient_email,max_redemptions,grant_duration_days,redeem_before,created_by,grant_reason)
   values(decode(p_args->>'code_digest_hex','hex'),trim(p_args->>'label'),v_version,v_plan,v_source,v_email,v_limit,v_days,v_deadline,v_actor,v_reason) returning * into v_invite;
   v_id:=v_invite.invite_id; v_result:=to_jsonb(v_invite)-'code_digest';
 else
   v_id:=(p_args->>'invite_id')::uuid;
   update subscriptions.subscription_invites set revoked_at=v_now,revoked_by=v_actor where invite_id=v_id and revoked_at is null returning * into v_invite;
   if not found then raise exception 'INVITATION_NOT_ACTIVE'; end if;
   v_result:=jsonb_build_object('invite_id',v_id,'revoked_at',v_invite.revoked_at);
 end if;
 insert into subscriptions.administrator_events(operation_key,actor_user_id,actor_kind,event_type,target_id,reason)
 values('admin:'||v_key,v_actor,'administrator',case p_action when 'assign' then 'subscription_assigned' when 'revoke_assignment' then 'subscription_revoked' when 'create_invite' then 'invite_created' else 'invite_revoked' end,v_id,v_reason);
 return v_result;
end;
$$;
revoke all on function subscriptions.admin_operation(text,jsonb) from public,anon,authenticated,service_role;
grant execute on function subscriptions.admin_operation(text,jsonb) to authenticated;
create function public.subscription_admin_operation(p_action text,p_args jsonb default '{}'::jsonb) returns jsonb language sql security invoker set search_path='' as $$ select subscriptions.admin_operation(p_action,p_args); $$;
revoke all on function public.my_subscription_entitlements(),public.my_subscription_usage(),public.redeem_subscription_invitation(bytea),public.subscription_admin_operation(text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.my_subscription_entitlements(),public.my_subscription_usage(),public.redeem_subscription_invitation(bytea),public.subscription_admin_operation(text,jsonb) to authenticated;
commit;
