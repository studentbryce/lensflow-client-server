-- Online staging cleanup: only expired unclaimed or successfully committed
-- reservations. Interrupted canonical writes remain maintenance-only.
alter table subscriptions.storage_reconciliation_jobs
 add column stage_rechecks bigint not null default 0 check(stage_rechecks>=0),
 add column last_absent_at timestamptz;
create index storage_reconciliation_due_online_stage on subscriptions.storage_reconciliation_jobs(photographer_id,next_attempt_at)
 where execution_mode='online' and kind in ('website_stage','gallery_stage');
create function subscriptions.online_stage_cleanup_target(p_pid uuid,p_kind text,p_target uuid)
returns jsonb language plpgsql stable set search_path='' as $$
declare u subscriptions.website_media_uploads%rowtype; g subscriptions.upload_reservations%rowtype; k text; v_terminal boolean; v_bytes bigint;
begin
 if p_kind='website_stage' then
  select * into u from subscriptions.website_media_uploads where photographer_id=p_pid and upload_id=p_target;
  if not found or u.cleanup_after>clock_timestamp() then return null; end if;
  if u.state not in ('reserved','cleanup','completed','cancelled') and not (u.state='abandoning' and exists(select 1 from subscriptions.storage_reconciliation_jobs j where j.kind=p_kind and j.target_id=p_target and j.photographer_id=p_pid and j.execution_mode='online')) then return null; end if;
  v_terminal:=u.state in ('completed','cancelled'); k:=p_pid::text||'/staging/website/'||p_target::text; v_bytes:=u.byte_size;
  if u.staging_key<>k then raise exception 'INVALID_RECONCILIATION_OBJECT'; end if;
 elsif p_kind='gallery_stage' then
  select * into g from subscriptions.upload_reservations where photographer_id=p_pid and reservation_id=p_target;
  if not found or g.cleanup_after>clock_timestamp() or g.state not in ('reserved','committed_cleanup','completed','cancelled') then return null; end if;
  v_terminal:=g.state in ('completed','cancelled'); k:=p_pid::text||'/staging/'||p_target::text; v_bytes:=g.byte_size;
  if g.staging_key<>k then raise exception 'INVALID_RECONCILIATION_OBJECT'; end if;
 else return null;
 end if;
 if v_terminal and not exists(select 1 from subscriptions.storage_reconciliation_jobs j where j.kind=p_kind and j.target_id=p_target and j.photographer_id=p_pid and j.execution_mode='online') then return null; end if;
 if exists(select 1 from subscriptions.storage_objects o where o.provider='r2' and o.bucket_name='lensflow-v2-private-media' and o.object_key=k) then raise exception 'RECONCILIATION_REGISTRY_MISMATCH'; end if;
 return jsonb_build_object('key',k,'terminal',v_terminal,'bytes',v_bytes);
end $$;
revoke all on function subscriptions.online_stage_cleanup_target(uuid,text,uuid) from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime,lensflow_v2_reconciliation_worker;
CREATE OR REPLACE FUNCTION subscriptions.reconciliation_candidates_for_mode(p_pid uuid, p_mode text)
 RETURNS TABLE(kind text, target_id uuid, priority integer, eligible_at timestamp with time zone)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 select x.kind,x.target_id,x.priority,
 case when p_mode='maintenance' then x.eligible_at
      when x.kind='publication' then q.updated_at+interval '15 minutes'
      when x.kind in ('website_stage','gallery_stage') then x.eligible_at
      else a.detached_since+interval '24 hours' end
 from subscriptions.reconciliation_candidates(p_pid) x
 left join subscriptions.public_media_publications q on x.kind='publication' and q.publication_id=x.target_id and q.photographer_id=p_pid
 left join subscriptions.public_media_assets a on x.kind='draft' and a.asset_id=x.target_id and a.photographer_id=p_pid
 where p_mode='maintenance' or (p_mode='online' and (
 (x.kind in ('website_stage','gallery_stage') and subscriptions.online_stage_cleanup_target(p_pid,x.kind,x.target_id) is not null)
 or (x.kind='publication' and q.state='retiring' and q.object_id is not null)
 or (x.kind='draft' and a.state in ('draft','deleting') and a.object_id is not null and a.detached_since is not null)
 ))
 union all
 select j.kind,j.target_id,5,j.next_attempt_at from subscriptions.storage_reconciliation_jobs j
 where p_mode='online' and j.photographer_id=p_pid and j.execution_mode='online' and j.kind in ('website_stage','gallery_stage')
 and (subscriptions.online_stage_cleanup_target(p_pid,j.kind,j.target_id)->>'terminal')::boolean is true;
$function$
;
CREATE OR REPLACE FUNCTION subscriptions.claim_storage_reconciliation(p_pid uuid, p_mode text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare c record; r jsonb; v_objects jsonb:='[]'; v_key text; v_token uuid:=gen_random_uuid(); j subscriptions.storage_reconciliation_jobs%rowtype; v_stage jsonb;
begin
 perform subscriptions.reconciliation_require_scope(p_pid,p_mode);
 select x.* into c from subscriptions.reconciliation_candidates_for_mode(p_pid,p_mode) x
 left join subscriptions.storage_reconciliation_jobs q on q.kind=x.kind and q.target_id=x.target_id
 where x.eligible_at<=clock_timestamp() and (q.kind is null or (q.state='retry' and q.next_attempt_at<=clock_timestamp()) or (q.state='leased' and q.lease_until<=clock_timestamp()) or (p_mode='online' and x.priority=5 and q.state='completed'))
 order by x.priority,x.eligible_at,x.target_id limit 1;
 if not found then return null; end if;
 if p_mode='online' and c.kind in ('website_stage','gallery_stage') then
  v_stage:=subscriptions.online_stage_cleanup_target(p_pid,c.kind,c.target_id);
  if v_stage is null then raise exception 'INVALID_RECONCILIATION_OBJECT'; end if;
  if not (v_stage->>'terminal')::boolean then
   if c.kind='website_stage' then r:=subscriptions.website_media_stage_cleanup(c.target_id,'begin');
    if (r->>'staging_key')<>(v_stage->>'key') or r->>'state' not in ('cleanup','abandoning') then raise exception 'INVALID_RECONCILIATION_OBJECT'; end if;
   else r:=subscriptions.gallery_recovery_runtime(c.target_id,'begin');
    if r->>'recovery_started'<>'true' or r->'paths'<>jsonb_build_array(v_stage->>'key') then raise exception 'INVALID_RECONCILIATION_OBJECT'; end if;
   end if;
  end if;
  v_objects:=jsonb_build_array(subscriptions.reconciliation_claim_object(p_pid,'lensflow-v2-private-media',v_stage->>'key',null,null));
 elsif c.kind='website_stage' then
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
 return jsonb_build_object('kind',j.kind,'target_id',j.target_id,'photographer_id',p_pid,'token',j.claim_token,'objects',j.objects,'lease_until',j.lease_until,'attempts',j.attempts,'stage_recheck',coalesce((v_stage->>'terminal')::boolean,false));
end $function$
;
CREATE OR REPLACE FUNCTION subscriptions.finish_storage_reconciliation(p_pid uuid, p_kind text, p_target uuid, p_token uuid, p_error text, p_mode text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare j subscriptions.storage_reconciliation_jobs%rowtype; r jsonb; v_stage jsonb;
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
 if p_mode='online' and p_kind in ('website_stage','gallery_stage') then
  v_stage:=subscriptions.online_stage_cleanup_target(p_pid,p_kind,p_target);
  if v_stage is null or j.objects<>jsonb_build_array(subscriptions.reconciliation_claim_object(p_pid,'lensflow-v2-private-media',v_stage->>'key',null,null)) then raise exception 'INVALID_RECONCILIATION_OBJECT'; end if;
 end if;
 -- The restricted worker reports success ONLY after verifying every exact key absent.
 if p_kind='website_stage' then r:=subscriptions.website_media_stage_cleanup(p_target,'complete');
 elsif p_kind='gallery_stage' then r:=subscriptions.gallery_recovery_runtime(p_target,'complete');
 elsif p_kind='preview' then r:=subscriptions.gallery_preview_recovery_runtime(p_target,'complete');
 else r:=subscriptions.public_media_cleanup_runtime(p_pid,p_kind,p_target,'complete'); end if;
 if (p_kind in ('website_stage','gallery_stage') and r->>'state' not in ('completed','cancelled')) or (p_kind='preview' and r->>'state'<>'cancelled') or (p_kind in ('publication','draft') and r->>'state'<>'deleted') then raise exception 'RECONCILIATION_INCOMPLETE'; end if;
 update subscriptions.storage_reconciliation_jobs set state='completed',claim_token=null,lease_until=null,last_error=null,updated_at=clock_timestamp(),
 stage_rechecks=stage_rechecks+case when coalesce((v_stage->>'terminal')::boolean,false) then 1 else 0 end,
 last_absent_at=case when v_stage is not null then clock_timestamp() else last_absent_at end,
 next_attempt_at=case when v_stage is not null then clock_timestamp()+case when stage_rechecks=0 and not (v_stage->>'terminal')::boolean then interval '15 minutes' when stage_rechecks<1 then interval '1 hour' else interval '24 hours' end else next_attempt_at end where kind=p_kind and target_id=p_target;
 return jsonb_build_object('state','completed');
end $function$
;
CREATE OR REPLACE FUNCTION subscriptions.reserved_storage_bytes(p_photographer_id uuid)
 RETURNS bigint
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 select (coalesce((select sum(case when state in ('reserved','finalizing') then byte_size*2+preview_bytes when state in ('committed_cleanup','cancelled_cleanup') then byte_size+preview_bytes else 0 end) from subscriptions.upload_reservations where photographer_id=p_photographer_id),0)
 +coalesce((select sum(byte_size) from subscriptions.gallery_preview_revisions where photographer_id=p_photographer_id and state='pending'),0)
 +coalesce((select sum(byte_size) from subscriptions.public_media_assets where photographer_id=p_photographer_id and state in ('allocated','writing','abandoning')),0)
 +coalesce((select sum(byte_size) from subscriptions.public_media_publications where photographer_id=p_photographer_id and state in ('writing','abandoning')),0)
 +coalesce((select sum(byte_size) from subscriptions.website_media_uploads where photographer_id=p_photographer_id and state in ('reserved','finalizing','cleanup','abandoning')),0)
 +coalesce((select sum(u.byte_size) from subscriptions.storage_reconciliation_jobs j join subscriptions.website_media_uploads u on u.upload_id=j.target_id and u.photographer_id=j.photographer_id
  where j.photographer_id=p_photographer_id and j.kind='website_stage' and j.execution_mode='online' and j.state in ('retry','leased') and u.state in ('completed','cancelled')),0)
 +coalesce((select sum(g.byte_size) from subscriptions.storage_reconciliation_jobs j join subscriptions.upload_reservations g on g.reservation_id=j.target_id and g.photographer_id=j.photographer_id
  where j.photographer_id=p_photographer_id and j.kind='gallery_stage' and j.execution_mode='online' and j.state in ('retry','leased') and g.state in ('completed','cancelled')),0))::bigint;
$function$
;
