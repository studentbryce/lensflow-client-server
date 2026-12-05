-- V2.3.8c: bounded, leased reconciliation for explicitly drained V2 tenants.
-- No schedule or scope is enabled by this migration.
create table subscriptions.storage_reconciliation_scopes (
 photographer_id uuid primary key references public.photographer_profiles(photographer_id),
 enabled boolean not null default false,
 drained_until timestamptz not null,
 note text not null check(length(note) between 1 and 500)
);
create table subscriptions.storage_reconciliation_jobs (
 kind text not null check(kind in ('website_stage','gallery_stage','preview','publication','draft')),
 target_id uuid not null,
 photographer_id uuid not null references public.photographer_profiles(photographer_id),
 state text not null check(state in ('leased','retry','completed')),
 attempts integer not null check(attempts>0),
 claim_token uuid,
 lease_until timestamptz,
 next_attempt_at timestamptz not null default clock_timestamp(),
 objects jsonb not null check(jsonb_typeof(objects)='array'),
 last_error text,
 updated_at timestamptz not null default clock_timestamp(),
 primary key(kind,target_id)
);
alter table subscriptions.storage_reconciliation_scopes enable row level security;
alter table subscriptions.storage_reconciliation_jobs enable row level security;
revoke all on subscriptions.storage_reconciliation_scopes,subscriptions.storage_reconciliation_jobs from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime;
create role lensflow_v2_reconciliation_worker nologin noinherit nobypassrls;
grant usage on schema subscriptions to lensflow_v2_reconciliation_worker;
-- Scope must be explicitly set by the operator, and automatically expires.
-- Initially only the synthetic fixture with verified inventory is eligible.
create function subscriptions.reconciliation_require_scope(p_pid uuid)
returns void language plpgsql set search_path='' as $$
begin
 perform subscriptions.lock_resource_usage(p_pid);
 if not exists(select 1 from subscriptions.storage_reconciliation_scopes s
 join public.photographer_profiles pp on pp.photographer_id=s.photographer_id
 join auth.users u on u.id=pp.user_id
 where s.photographer_id=p_pid and s.enabled and s.drained_until>clock_timestamp()+interval '5 minutes'
 and u.raw_app_meta_data->>'lensflow_test_fixture'='true')
 or not exists(select 1 from subscriptions.storage_inventory_state where photographer_id=p_pid)
 or exists(select 1 from subscriptions.gallery_storage_pilots where photographer_id=p_pid and enabled)
 then raise exception 'RECONCILIATION_SCOPE_DISABLED'; end if;
end $$;
revoke all on function subscriptions.reconciliation_require_scope(uuid) from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime,lensflow_v2_reconciliation_worker;

create function subscriptions.reconciliation_candidates(p_pid uuid)
returns table(kind text,target_id uuid,priority integer,eligible_at timestamptz)
language sql stable set search_path='' as $$
 select 'website_stage',u.upload_id,1,u.cleanup_after from subscriptions.website_media_uploads u
 where u.photographer_id=p_pid and u.state in ('reserved','finalizing','cleanup','abandoning')
 union all
 select 'gallery_stage',g.reservation_id,1,g.cleanup_after from subscriptions.upload_reservations g
 where g.photographer_id=p_pid and g.state not in ('completed','cancelled')
 union all
 select 'preview',r.revision_id,2,r.created_at+interval '75 minutes' from subscriptions.gallery_preview_revisions r
 where r.photographer_id=p_pid and r.state='pending'
 union all
 select 'publication',q.publication_id,3,case when q.state='retiring' then q.updated_at else q.updated_at+interval '75 minutes' end
 from subscriptions.public_media_publications q where q.photographer_id=p_pid and q.state in ('retiring','writing','abandoning')
 union all
 select 'draft',a.asset_id,4,case when a.state in ('draft','deleting') then a.updated_at else a.updated_at+interval '75 minutes' end
 from subscriptions.public_media_assets a
 where a.photographer_id=p_pid and a.state in ('allocated','writing','abandoning','draft','deleting')
 and not exists(select 1 from subscriptions.website_media_uploads u where u.photographer_id=p_pid and u.operation_key=a.operation_key and u.state not in ('completed','cancelled'))
 and not exists(select 1 from subscriptions.website_media_attachments t where t.asset_id=a.asset_id)
 and not exists(select 1 from subscriptions.portfolio_media_attachments t where t.asset_id=a.asset_id)
 and not exists(select 1 from subscriptions.business_media_attachments t where t.asset_id=a.asset_id)
 and not exists(select 1 from subscriptions.public_media_publications q where q.asset_id=a.asset_id and q.state<>'deleted');
$$;
revoke all on function subscriptions.reconciliation_candidates(uuid) from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime,lensflow_v2_reconciliation_worker;

-- Build a canonical object reference from the existing lifecycle result.
-- Registered objects must match the exact tenant, bucket, key, size and state.
create function subscriptions.reconciliation_claim_object(p_pid uuid,p_bucket text,p_key text,p_object uuid,p_bytes bigint)
returns jsonb language plpgsql stable set search_path='' as $$
declare o subscriptions.storage_objects%rowtype;
begin
 if p_key is null or left(p_key,length(p_pid::text)+1)<>p_pid::text||'/' or p_key !~ '^[a-zA-Z0-9][a-zA-Z0-9._/-]*$' or p_key ~ '(^|/)[.]{1,2}(/|$)' or p_key like '%//%' or length(p_key)>900
 or p_bucket not in ('lensflow-v2-private-media','lensflow-v2-public-media') then raise exception 'INVALID_RECONCILIATION_OBJECT'; end if;
 if p_object is not null then
  select * into o from subscriptions.storage_objects where object_id=p_object and photographer_id=p_pid and provider='r2' and bucket_name=p_bucket and object_key=p_key and byte_size=p_bytes and state='pending_delete';
  if not found or o.provider_etag is null then raise exception 'RECONCILIATION_REGISTRY_MISMATCH'; end if;
 elsif exists(select 1 from subscriptions.storage_objects where provider='r2' and bucket_name=p_bucket and object_key=p_key) then raise exception 'RECONCILIATION_REGISTRY_MISMATCH'; end if;
 return jsonb_build_object('bucket',p_bucket,'key',p_key,'size',case when p_object is not null then p_bytes end,'etag',o.provider_etag);
end $$;
revoke all on function subscriptions.reconciliation_claim_object(uuid,text,text,uuid,bigint) from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime,lensflow_v2_reconciliation_worker;

create function subscriptions.claim_storage_reconciliation(p_pid uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare c record; r jsonb; v_objects jsonb:='[]'; v_key text; v_token uuid:=gen_random_uuid(); j subscriptions.storage_reconciliation_jobs%rowtype;
begin
 perform subscriptions.reconciliation_require_scope(p_pid);
 select x.* into c from subscriptions.reconciliation_candidates(p_pid) x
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
 insert into subscriptions.storage_reconciliation_jobs as jobs(kind,target_id,photographer_id,state,attempts,claim_token,lease_until,objects)
 values(c.kind,c.target_id,p_pid,'leased',1,v_token,clock_timestamp()+interval '5 minutes',v_objects)
 on conflict(kind,target_id) do update set state='leased',attempts=jobs.attempts+1,claim_token=excluded.claim_token,lease_until=excluded.lease_until,objects=excluded.objects,updated_at=clock_timestamp()
 where jobs.photographer_id=p_pid and jobs.objects=excluded.objects returning * into j;
 if not found then raise exception 'RECONCILIATION_CLAIM_CONFLICT'; end if;
 return jsonb_build_object('kind',j.kind,'target_id',j.target_id,'photographer_id',p_pid,'token',j.claim_token,'objects',j.objects,'lease_until',j.lease_until,'attempts',j.attempts);
end $$;
revoke all on function subscriptions.claim_storage_reconciliation(uuid) from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime,lensflow_v2_reconciliation_worker;
grant execute on function subscriptions.claim_storage_reconciliation(uuid) to lensflow_v2_gallery_runtime,lensflow_v2_reconciliation_worker;

create function subscriptions.finish_storage_reconciliation(p_pid uuid,p_kind text,p_target uuid,p_token uuid,p_error text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare j subscriptions.storage_reconciliation_jobs%rowtype; r jsonb;
begin
 perform subscriptions.reconciliation_require_scope(p_pid);
 select * into j from subscriptions.storage_reconciliation_jobs where photographer_id=p_pid and kind=p_kind and target_id=p_target for update;
 if not found or j.state<>'leased' or j.claim_token is distinct from p_token or j.lease_until<=clock_timestamp() then raise exception 'RECONCILIATION_LEASE_INVALID'; end if;
 if p_error is not null then
  if p_error not in ('PROVIDER_UNAVAILABLE','OBJECT_METADATA_MISMATCH','DELETE_UNVERIFIED','INVALID_JOB','DEADLINE_REACHED','COMPLETION_UNCERTAIN') then raise exception 'INVALID_RECONCILIATION_ERROR'; end if;
  update subscriptions.storage_reconciliation_jobs set state='retry',claim_token=null,lease_until=null,next_attempt_at=clock_timestamp()+make_interval(mins=>least(1440,15*(2^least(j.attempts-1,7))::integer)),last_error=p_error,updated_at=clock_timestamp()
  where kind=p_kind and target_id=p_target;
  return jsonb_build_object('state','retry');
 end if;
 -- The restricted worker reports success ONLY after verifying every exact key absent.
 if p_kind='website_stage' then r:=subscriptions.website_media_stage_cleanup(p_target,'complete');
 elsif p_kind='gallery_stage' then r:=subscriptions.gallery_recovery_runtime(p_target,'complete');
 elsif p_kind='preview' then r:=subscriptions.gallery_preview_recovery_runtime(p_target,'complete');
 else r:=subscriptions.public_media_cleanup_runtime(p_pid,p_kind,p_target,'complete'); end if;
 if (p_kind in ('website_stage','gallery_stage') and r->>'state' not in ('completed','cancelled')) or (p_kind='preview' and r->>'state'<>'cancelled') or (p_kind in ('publication','draft') and r->>'state'<>'deleted') then raise exception 'RECONCILIATION_INCOMPLETE'; end if;
 update subscriptions.storage_reconciliation_jobs set state='completed',claim_token=null,lease_until=null,last_error=null,updated_at=clock_timestamp() where kind=p_kind and target_id=p_target;
 return jsonb_build_object('state','completed');
end $$;
revoke all on function subscriptions.finish_storage_reconciliation(uuid,text,uuid,uuid,text) from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime,lensflow_v2_reconciliation_worker;
grant execute on function subscriptions.finish_storage_reconciliation(uuid,text,uuid,uuid,text) to lensflow_v2_gallery_runtime,lensflow_v2_reconciliation_worker;

create function subscriptions.storage_reconciliation_status(p_pid uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare j jsonb; v_eligible bigint; v_deferred bigint;
begin
 perform subscriptions.reconciliation_require_scope(p_pid);
 select count(*) filter(where eligible_at<=clock_timestamp()),count(*) filter(where eligible_at>clock_timestamp()) into v_eligible,v_deferred from subscriptions.reconciliation_candidates(p_pid);
 select coalesce(jsonb_object_agg(state,n),'{}') into j from (select state,count(*) n from subscriptions.storage_reconciliation_jobs where photographer_id=p_pid group by state) counts;
 return jsonb_build_object('eligible',v_eligible,'deferred',v_deferred,'jobs',j,'registered_bytes',subscriptions.registered_storage_bytes(p_pid),'reserved_bytes',subscriptions.reserved_storage_bytes(p_pid));
end $$;
revoke all on function subscriptions.storage_reconciliation_status(uuid) from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime,lensflow_v2_reconciliation_worker;
grant execute on function subscriptions.storage_reconciliation_status(uuid) to lensflow_v2_gallery_runtime,lensflow_v2_reconciliation_worker;
