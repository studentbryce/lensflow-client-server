-- V2.3.8c: online cleanup of committed immutable versions only.
alter table subscriptions.storage_reconciliation_scopes
 add column mode text not null default 'maintenance' check(mode in ('maintenance','online')),
 add column no_shared_cache boolean not null default false;
alter table subscriptions.storage_reconciliation_jobs
 add column execution_mode text not null default 'maintenance' check(execution_mode in ('maintenance','online'));
alter table subscriptions.public_media_assets add column detached_since timestamptz;
update subscriptions.public_media_assets a set detached_since=clock_timestamp()
 where a.state='draft'
 and not exists(select 1 from subscriptions.website_media_attachments t where t.asset_id=a.asset_id)
 and not exists(select 1 from subscriptions.portfolio_media_attachments t where t.asset_id=a.asset_id)
 and not exists(select 1 from subscriptions.business_media_attachments t where t.asset_id=a.asset_id);
create function subscriptions.refresh_draft_detachment(p_pid uuid,p_asset uuid)
returns void language plpgsql set search_path='' as $$
begin
 perform subscriptions.lock_resource_usage(p_pid);
 update subscriptions.public_media_assets a set detached_since=case
 when exists(select 1 from subscriptions.website_media_attachments t where t.asset_id=a.asset_id)
 or exists(select 1 from subscriptions.portfolio_media_attachments t where t.asset_id=a.asset_id)
 or exists(select 1 from subscriptions.business_media_attachments t where t.asset_id=a.asset_id)
 then null else coalesce(a.detached_since,clock_timestamp()) end
 where a.asset_id=p_asset and a.photographer_id=p_pid and a.state='draft';
end $$;
revoke all on function subscriptions.refresh_draft_detachment(uuid,uuid) from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime,lensflow_v2_reconciliation_worker;
create function subscriptions.track_draft_detachment()
returns trigger language plpgsql set search_path='' as $$
begin
 if tg_op='UPDATE' then
  if old.asset_id=new.asset_id then return new; end if;
  perform subscriptions.refresh_draft_detachment(old.photographer_id,old.asset_id);
 elsif tg_op='DELETE' then
  perform subscriptions.refresh_draft_detachment(old.photographer_id,old.asset_id);
  return old;
 end if;
 perform subscriptions.refresh_draft_detachment(new.photographer_id,new.asset_id);
 return new;
end $$;
revoke all on function subscriptions.track_draft_detachment() from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime,lensflow_v2_reconciliation_worker;
create trigger track_website_draft_detachment after insert or update of asset_id or delete on subscriptions.website_media_attachments for each row execute function subscriptions.track_draft_detachment();
create trigger track_portfolio_draft_detachment after insert or update of asset_id or delete on subscriptions.portfolio_media_attachments for each row execute function subscriptions.track_draft_detachment();
create trigger track_business_draft_detachment after insert or update of asset_id or delete on subscriptions.business_media_attachments for each row execute function subscriptions.track_draft_detachment();

create function subscriptions.reconciliation_candidates_for_mode(p_pid uuid,p_mode text)
returns table(kind text,target_id uuid,priority integer,eligible_at timestamptz)
language sql stable set search_path='' as $$
 select x.kind,x.target_id,x.priority,
 case when p_mode='maintenance' then x.eligible_at
      when x.kind='publication' then q.updated_at+interval '15 minutes'
      else a.detached_since+interval '24 hours' end
 from subscriptions.reconciliation_candidates(p_pid) x
 left join subscriptions.public_media_publications q on x.kind='publication' and q.publication_id=x.target_id and q.photographer_id=p_pid
 left join subscriptions.public_media_assets a on x.kind='draft' and a.asset_id=x.target_id and a.photographer_id=p_pid
 where p_mode='maintenance' or (p_mode='online' and (
 (x.kind='publication' and q.state='retiring' and q.object_id is not null)
 or (x.kind='draft' and a.state in ('draft','deleting') and a.object_id is not null and a.detached_since is not null)
 ));
$$;
revoke all on function subscriptions.reconciliation_candidates_for_mode(uuid,text) from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime,lensflow_v2_reconciliation_worker;
CREATE OR REPLACE FUNCTION subscriptions.commit_public_media_draft(p_pid uuid, p_asset_id uuid, p_size bigint, p_sha256 text, p_etag text)
 RETURNS subscriptions.public_media_assets
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare a subscriptions.public_media_assets%rowtype; v_object uuid;
begin
 perform subscriptions.lock_resource_usage(p_pid);
 select * into a from subscriptions.public_media_assets where photographer_id=p_pid and asset_id=p_asset_id;
 if not found then raise exception 'DRAFT_NOT_FOUND'; end if;
 if a.byte_size is distinct from p_size or a.content_sha256 is distinct from p_sha256 or p_etag is null or length(btrim(p_etag)) not between 1 and 255 then raise exception 'UPLOAD_METADATA_MISMATCH'; end if;
 if a.state='draft' then
   if not exists(select 1 from subscriptions.storage_objects where object_id=a.object_id and provider_etag=p_etag and state='retained') then raise exception 'UPLOAD_METADATA_MISMATCH'; end if;
   return a;
 end if;
 if a.state<>'writing' then raise exception 'DRAFT_NOT_WRITABLE'; end if;
 insert into subscriptions.storage_objects(photographer_id,provider,bucket_name,object_key,purpose,entity_id,byte_size,content_type,provider_etag,verified_at)
 values(p_pid,'r2','lensflow-v2-private-media',a.draft_key,'draft',a.asset_id,p_size,'image/webp',p_etag,clock_timestamp()) returning object_id into v_object;
 update subscriptions.public_media_assets set state='draft',object_id=v_object,detached_since=clock_timestamp(),updated_at=clock_timestamp() where asset_id=p_asset_id returning * into a;
 return a;
end $function$
;
CREATE OR REPLACE FUNCTION subscriptions.reconciliation_require_scope(p_pid uuid, p_mode text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
 if p_mode is null or p_mode not in ('maintenance','online') then raise exception 'RECONCILIATION_SCOPE_DISABLED'; end if;
 perform subscriptions.lock_resource_usage(p_pid);
 if not exists(select 1 from subscriptions.storage_reconciliation_scopes s
 join public.photographer_profiles pp on pp.photographer_id=s.photographer_id
 join auth.users u on u.id=pp.user_id
 where s.photographer_id=p_pid and s.enabled and s.mode=p_mode and (p_mode='maintenance' or s.no_shared_cache) and s.drained_until>clock_timestamp()+interval '5 minutes'
 and u.raw_app_meta_data->>'lensflow_test_fixture'='true')
 or not exists(select 1 from subscriptions.storage_inventory_state where photographer_id=p_pid)
 or exists(select 1 from subscriptions.gallery_storage_pilots where photographer_id=p_pid and enabled)
 then raise exception 'RECONCILIATION_SCOPE_DISABLED'; end if;
end $function$
;
revoke all on function subscriptions.reconciliation_require_scope(uuid,text) from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime,lensflow_v2_reconciliation_worker;
CREATE OR REPLACE FUNCTION subscriptions.claim_storage_reconciliation(p_pid uuid, p_mode text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare c record; r jsonb; v_objects jsonb:='[]'; v_key text; v_token uuid:=gen_random_uuid(); j subscriptions.storage_reconciliation_jobs%rowtype;
begin
 perform subscriptions.reconciliation_require_scope(p_pid,p_mode);
 select x.* into c from subscriptions.reconciliation_candidates_for_mode(p_pid,p_mode) x
 left join subscriptions.storage_reconciliation_jobs q on q.kind=x.kind and q.target_id=x.target_id
 where x.eligible_at<=clock_timestamp() and (q.kind is null or (q.state='retry' and q.next_attempt_at<=clock_timestamp()) or (q.state='leased' and q.lease_until<=clock_timestamp()))
 order by x.priority,x.eligible_at,x.target_id limit 1;
 if not found then return null; end if;
 if c.kind='website_stage' then
  r:=subscriptions.website_media_stage_cleanup(c.target_id,'begin');
  if r->>'photographer_id'<>p_pid::text or r->>'staging_key'<>p_pid::text||'/staging/website/'||c.target_id::text or r->>'state' not in ('cleanup','abandoning') then raise exception 'INVALID_RECONCILIATION_OBJECT'; end if;
  v_objects:=jsonb_build_array(subscriptions.reconciliation_claim_object(p_pid,'lensflow-v2-private-media',r->>'staging_key',null,null));
 elsif c.kind in ('gallery_stage','preview') then
  if c.kind='gallery_stage' then r:=subscriptions.gallery_recovery_runtime(c.target_id,'begin');
  else r:=subscriptions.gallery_preview_recovery_runtime(c.target_id,'begin'); end if;
  if r->>'recovery_started'<>'true' or r->>'eligible'<>'true' or jsonb_array_length(r->'paths') not between 1 and 3 then raise exception 'INVALID_RECONCILIATION_OBJECT'; end if;
  for v_key in select jsonb_array_elements_text(r->'paths') loop
   v_objects:=v_objects||jsonb_build_array(subscriptions.reconciliation_claim_object(p_pid,'lensflow-v2-private-media',v_key,null,null));
  end loop;
 else
  r:=subscriptions.public_media_cleanup_runtime(p_pid,c.kind,c.target_id,'begin');
  if r->>'photographer_id'<>p_pid::text then raise exception 'INVALID_RECONCILIATION_OBJECT'; end if;
  if c.kind='publication' then
   if r->>'state' not in ('retiring','abandoning') or r->>'public_key'<>p_pid::text||'/published/'||(r->>'slot')||'/'||(r->>'entity_id')||'/'||c.target_id::text||'.webp' then raise exception 'INVALID_RECONCILIATION_OBJECT'; end if;
   v_objects:=jsonb_build_array(subscriptions.reconciliation_claim_object(p_pid,'lensflow-v2-public-media',r->>'public_key',(r->>'object_id')::uuid,(r->>'byte_size')::bigint));
  else
   if r->>'state' not in ('deleting','abandoning') or r->>'draft_key'<>p_pid::text||'/drafts/'||(r->>'slot')||'/'||c.target_id::text||'.webp' then raise exception 'INVALID_RECONCILIATION_OBJECT'; end if;
   v_objects:=jsonb_build_array(subscriptions.reconciliation_claim_object(p_pid,'lensflow-v2-private-media',r->>'draft_key',(r->>'object_id')::uuid,(r->>'byte_size')::bigint));
  end if;
 end if;
 insert into subscriptions.storage_reconciliation_jobs as jobs(kind,target_id,photographer_id,state,attempts,claim_token,lease_until,objects,execution_mode)
 values(c.kind,c.target_id,p_pid,'leased',1,v_token,clock_timestamp()+interval '5 minutes',v_objects,p_mode)
 on conflict(kind,target_id) do update set state='leased',attempts=jobs.attempts+1,claim_token=excluded.claim_token,lease_until=excluded.lease_until,objects=excluded.objects,execution_mode=excluded.execution_mode,updated_at=clock_timestamp()
 where jobs.photographer_id=p_pid and jobs.objects=excluded.objects returning * into j;
 if not found then raise exception 'RECONCILIATION_CLAIM_CONFLICT'; end if;
 return jsonb_build_object('kind',j.kind,'target_id',j.target_id,'photographer_id',p_pid,'token',j.claim_token,'objects',j.objects,'lease_until',j.lease_until,'attempts',j.attempts);
end $function$
;
CREATE OR REPLACE FUNCTION subscriptions.finish_storage_reconciliation(p_pid uuid, p_kind text, p_target uuid, p_token uuid, p_error text, p_mode text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare j subscriptions.storage_reconciliation_jobs%rowtype; r jsonb;
begin
 perform subscriptions.reconciliation_require_scope(p_pid,p_mode);
 select * into j from subscriptions.storage_reconciliation_jobs where photographer_id=p_pid and kind=p_kind and target_id=p_target for update;
 if not found or j.state<>'leased' or j.execution_mode<>p_mode or j.claim_token is distinct from p_token or j.lease_until<=clock_timestamp() then raise exception 'RECONCILIATION_LEASE_INVALID'; end if;
 if p_error is not null then
  if p_error not in ('PROVIDER_UNAVAILABLE','OBJECT_METADATA_MISMATCH','DELETE_UNVERIFIED','INVALID_JOB','DEADLINE_REACHED','COMPLETION_UNCERTAIN') then raise exception 'INVALID_RECONCILIATION_ERROR'; end if;
  update subscriptions.storage_reconciliation_jobs set state='retry',claim_token=null,lease_until=null,next_attempt_at=clock_timestamp()+make_interval(mins=>least(1440,15*(2^least(j.attempts-1,7))::integer)),last_error=p_error,updated_at=clock_timestamp()
  where kind=p_kind and target_id=p_target;
  return jsonb_build_object('state','retry');
 end if;
 if p_mode='online' and not exists(select 1 from subscriptions.reconciliation_candidates_for_mode(p_pid,p_mode) x where x.kind=p_kind and x.target_id=p_target and x.eligible_at<=clock_timestamp()) then raise exception 'RECONCILIATION_SCOPE_DISABLED'; end if;
 -- The restricted worker reports success ONLY after verifying every exact key absent.
 if p_kind='website_stage' then r:=subscriptions.website_media_stage_cleanup(p_target,'complete');
 elsif p_kind='gallery_stage' then r:=subscriptions.gallery_recovery_runtime(p_target,'complete');
 elsif p_kind='preview' then r:=subscriptions.gallery_preview_recovery_runtime(p_target,'complete');
 else r:=subscriptions.public_media_cleanup_runtime(p_pid,p_kind,p_target,'complete'); end if;
 if (p_kind in ('website_stage','gallery_stage') and r->>'state' not in ('completed','cancelled')) or (p_kind='preview' and r->>'state'<>'cancelled') or (p_kind in ('publication','draft') and r->>'state'<>'deleted') then raise exception 'RECONCILIATION_INCOMPLETE'; end if;
 update subscriptions.storage_reconciliation_jobs set state='completed',claim_token=null,lease_until=null,last_error=null,updated_at=clock_timestamp() where kind=p_kind and target_id=p_target;
 return jsonb_build_object('state','completed');
end $function$
;
CREATE OR REPLACE FUNCTION subscriptions.storage_reconciliation_status(p_pid uuid, p_mode text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare j jsonb; v_eligible bigint; v_deferred bigint;
begin
 perform subscriptions.reconciliation_require_scope(p_pid,p_mode);
 select count(*) filter(where eligible_at<=clock_timestamp()),count(*) filter(where eligible_at>clock_timestamp()) into v_eligible,v_deferred from subscriptions.reconciliation_candidates_for_mode(p_pid,p_mode);
 select coalesce(jsonb_object_agg(state,n),'{}') into j from (select state,count(*) n from subscriptions.storage_reconciliation_jobs where photographer_id=p_pid group by state) counts;
 return jsonb_build_object('eligible',v_eligible,'deferred',v_deferred,'jobs',j,'registered_bytes',subscriptions.registered_storage_bytes(p_pid),'reserved_bytes',subscriptions.reserved_storage_bytes(p_pid));
end $function$
;
revoke all on function subscriptions.claim_storage_reconciliation(uuid,text) from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime,lensflow_v2_reconciliation_worker;
grant execute on function subscriptions.claim_storage_reconciliation(uuid,text) to lensflow_v2_gallery_runtime,lensflow_v2_reconciliation_worker;
revoke all on function subscriptions.finish_storage_reconciliation(uuid,text,uuid,uuid,text,text) from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime,lensflow_v2_reconciliation_worker;
grant execute on function subscriptions.finish_storage_reconciliation(uuid,text,uuid,uuid,text,text) to lensflow_v2_gallery_runtime,lensflow_v2_reconciliation_worker;
revoke all on function subscriptions.storage_reconciliation_status(uuid,text) from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime,lensflow_v2_reconciliation_worker;
grant execute on function subscriptions.storage_reconciliation_status(uuid,text) to lensflow_v2_gallery_runtime,lensflow_v2_reconciliation_worker;
-- Keep old maintenance signatures as compatibility wrappers.
create or replace function subscriptions.claim_storage_reconciliation(p_pid uuid)
returns jsonb language sql security definer set search_path='' as $$ select subscriptions.claim_storage_reconciliation(p_pid,'maintenance') $$;
create or replace function subscriptions.finish_storage_reconciliation(p_pid uuid,p_kind text,p_target uuid,p_token uuid,p_error text default null)
returns jsonb language sql security definer set search_path='' as $$ select subscriptions.finish_storage_reconciliation(p_pid,p_kind,p_target,p_token,p_error,'maintenance') $$;
create or replace function subscriptions.storage_reconciliation_status(p_pid uuid)
returns jsonb language sql security definer set search_path='' as $$ select subscriptions.storage_reconciliation_status(p_pid,'maintenance') $$;
