-- V2.3.6b: immutable protected preview revisions.
create table subscriptions.gallery_preview_revisions (
 revision_id uuid primary key default gen_random_uuid(),
 photographer_id uuid not null references public.photographer_profiles(photographer_id) on delete restrict,
 gallery_id uuid not null,
 media_id uuid not null,
 previous_path text not null,
 replacement_path text not null unique,
 byte_size bigint not null check(byte_size between 1 and 10485760),
 state text not null default 'pending' check(state in ('pending','committed','cancelled')),
 created_at timestamptz not null default clock_timestamp(),
 finished_at timestamptz,
 recovery_started_at timestamptz,
 check((state='pending')=(finished_at is null))
);
create unique index gallery_preview_one_pending_idx on subscriptions.gallery_preview_revisions(media_id) where state='pending';
create index gallery_preview_revisions_tenant_idx on subscriptions.gallery_preview_revisions(photographer_id,state);
alter table subscriptions.gallery_preview_revisions enable row level security;
revoke all on subscriptions.gallery_preview_revisions from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime;

create or replace function subscriptions.reserved_storage_bytes(p_photographer_id uuid)
returns bigint language sql stable set search_path='' as $$
 select (coalesce((select sum(case when state in ('reserved','finalizing') then byte_size*2+preview_bytes
 when state in ('committed_cleanup','cancelled_cleanup') then byte_size+preview_bytes else 0 end)
 from subscriptions.upload_reservations where photographer_id=p_photographer_id),0)
 +coalesce((select sum(byte_size) from subscriptions.gallery_preview_revisions where photographer_id=p_photographer_id and state='pending'),0))::bigint;
$$;
revoke all on function subscriptions.reserved_storage_bytes(uuid) from public,anon,authenticated,service_role;

-- The old preview is the backup itself; never overwrite or duplicate its bytes.
create function subscriptions.gallery_preview_runtime(p_user_id uuid,p_gallery_id uuid,p_media_id uuid,p_action text,p_input jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_pid uuid; m public.media%rowtype; r subscriptions.gallery_preview_revisions%rowtype; v_id uuid; v_size bigint; v_etag text; v_path text;
begin
 select pp.photographer_id into v_pid from public.photographer_profiles pp
 join public.profiles p on p.user_id=pp.user_id
 join public.galleries g on g.photographer_id=pp.photographer_id
 where pp.user_id=p_user_id and p.role='photographer' and g.gallery_id=p_gallery_id;
 if not found then raise exception 'GALLERY_NOT_FOUND'; end if;
 perform subscriptions.lock_resource_usage(v_pid);
 select * into m from public.media where media_id=p_media_id and photographer_id=v_pid and gallery_id=p_gallery_id and storage_provider='r2' and media_type='image';
 if not found or m.thumbnail_path is null then raise exception 'MEDIA_NOT_FOUND'; end if;
 if p_action='claim' then
   if p_input->>'previousPath' is distinct from m.thumbnail_path then raise exception 'PREVIEW_CHANGED'; end if;
   if not exists(select 1 from subscriptions.storage_inventory_state where photographer_id=v_pid) then raise exception 'STORAGE_INVENTORY_UNVERIFIED'; end if;
   if not exists(select 1 from subscriptions.storage_objects where photographer_id=v_pid and provider='r2' and bucket_name='lensflow-v2-private-media' and purpose='preview' and entity_id=p_media_id and object_key=m.thumbnail_path and state='retained') then raise exception 'MEDIA_REGISTRY_INCOMPLETE'; end if;
   v_size:=(p_input->>'size')::bigint;
   if v_size is null or v_size not between 1 and 10485760 then raise exception 'INVALID_PREVIEW_SIZE'; end if;
   if exists(select 1 from subscriptions.gallery_preview_revisions where media_id=p_media_id and state='pending') then raise exception 'PREVIEW_REVISION_PENDING'; end if;
   if subscriptions.registered_storage_bytes(v_pid)::numeric+subscriptions.reserved_storage_bytes(v_pid)::numeric+v_size>subscriptions.quota_limit(v_pid,'storage_bytes') then raise exception using errcode='P0001',message='SUBSCRIPTION_QUOTA_EXCEEDED',detail='storage_bytes'; end if;
   v_id:=gen_random_uuid();
   v_path:=v_pid::text||'/'||p_gallery_id::text||'/previews/'||p_media_id::text||'/'||v_id::text||'.webp';
   insert into subscriptions.gallery_preview_revisions(revision_id,photographer_id,gallery_id,media_id,previous_path,replacement_path,byte_size)
   values(v_id,v_pid,p_gallery_id,p_media_id,m.thumbnail_path,v_path,v_size) returning * into r;
 elsif p_action='commit' then
   v_id:=(p_input->>'revisionId')::uuid;
   select * into r from subscriptions.gallery_preview_revisions where revision_id=v_id and photographer_id=v_pid and gallery_id=p_gallery_id and media_id=p_media_id;
   if not found then raise exception 'PREVIEW_REVISION_NOT_FOUND'; end if;
   if r.state='committed' then return to_jsonb(r); end if;
   if r.state<>'pending' or r.recovery_started_at is not null or m.thumbnail_path<>r.previous_path then raise exception 'PREVIEW_REVISION_PENDING'; end if;
   v_size:=(p_input->>'size')::bigint; v_etag:=p_input->>'etag';
   if v_size is distinct from r.byte_size or v_etag is null or length(btrim(v_etag)) not between 1 and 255 then raise exception 'UPLOAD_METADATA_MISMATCH'; end if;
   update subscriptions.storage_objects set purpose='preview_backup' where photographer_id=v_pid and provider='r2' and bucket_name='lensflow-v2-private-media' and purpose='preview' and entity_id=p_media_id and object_key=r.previous_path and state='retained';
   if not found then raise exception 'MEDIA_REGISTRY_INCOMPLETE'; end if;
   insert into subscriptions.storage_objects(photographer_id,provider,bucket_name,object_key,purpose,entity_id,byte_size,content_type,provider_etag,verified_at)
   values(v_pid,'r2','lensflow-v2-private-media',r.replacement_path,'preview',p_media_id,v_size,'image/webp',v_etag,clock_timestamp());
   update public.media set thumbnail_path=r.replacement_path where media_id=p_media_id and photographer_id=v_pid;
   update subscriptions.gallery_preview_revisions set state='committed',finished_at=clock_timestamp() where revision_id=v_id returning * into r;
 else raise exception 'INVALID_PREVIEW_ACTION';
 end if;
 return to_jsonb(r);
end;
$$;
revoke all on function subscriptions.gallery_preview_runtime(uuid,uuid,uuid,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function subscriptions.gallery_preview_runtime(uuid,uuid,uuid,text,jsonb) to lensflow_v2_gallery_runtime;

-- Explicit offline recovery of a failed, never-committed replacement only.
create function subscriptions.gallery_preview_recovery_runtime(p_revision_id uuid,p_action text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r subscriptions.gallery_preview_revisions%rowtype; v_pid uuid; paths jsonb;
begin
 select photographer_id into v_pid from subscriptions.gallery_preview_revisions where revision_id=p_revision_id;
 if not found then raise exception 'PREVIEW_REVISION_NOT_FOUND'; end if;
 perform subscriptions.lock_resource_usage(v_pid);
 select * into r from subscriptions.gallery_preview_revisions where revision_id=p_revision_id;
 if p_action not in ('inspect','begin','complete') then raise exception 'INVALID_RECOVERY_ACTION'; end if;
 if r.state<>'pending' then return jsonb_build_object('state',r.state,'paths','[]'::jsonb,'eligible',true); end if;
 if exists(select 1 from subscriptions.storage_objects where provider='r2' and bucket_name='lensflow-v2-private-media' and object_key=r.replacement_path) or exists(select 1 from public.media where thumbnail_path=r.replacement_path) then raise exception 'RECOVERY_REGISTRY_CONFLICT'; end if;
 paths:=jsonb_build_array(r.replacement_path);
 if p_action='begin' and r.recovery_started_at is null then
   update subscriptions.gallery_preview_revisions set recovery_started_at=clock_timestamp() where revision_id=p_revision_id returning * into r;
 elsif p_action='complete' then
   if r.recovery_started_at is null then raise exception 'RESERVATION_RECOVERY_REQUIRED'; end if;
   update subscriptions.gallery_preview_revisions set state='cancelled',finished_at=clock_timestamp() where revision_id=p_revision_id returning * into r;
   paths:='[]'::jsonb;
 end if;
 return jsonb_build_object('state',r.state,'paths',paths,'eligible',true,'recovery_started',r.recovery_started_at is not null);
end;
$$;
revoke all on function subscriptions.gallery_preview_recovery_runtime(uuid,text) from public,anon,authenticated,service_role;
grant execute on function subscriptions.gallery_preview_recovery_runtime(uuid,text) to lensflow_v2_gallery_runtime;

create or replace function subscriptions.gallery_delete_runtime(p_user_id uuid,p_gallery_id uuid,p_media_id uuid,p_action text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_pid uuid; m public.media%rowtype; d subscriptions.gallery_media_deletions%rowtype; ids uuid[]; backups uuid[]; paths jsonb;
begin
 select pp.photographer_id into v_pid from public.photographer_profiles pp
 join public.profiles p on p.user_id=pp.user_id
 join public.galleries g on g.photographer_id=pp.photographer_id
 where pp.user_id=p_user_id and p.role='photographer' and g.gallery_id=p_gallery_id;
 if not found then raise exception 'GALLERY_NOT_FOUND'; end if;
 perform subscriptions.lock_resource_usage(v_pid);
 select * into d from subscriptions.gallery_media_deletions where media_id=p_media_id and photographer_id=v_pid and gallery_id=p_gallery_id;
 if p_action='begin' and not found then
   select * into m from public.media where media_id=p_media_id and photographer_id=v_pid and gallery_id=p_gallery_id and storage_provider='r2';
   if not found then raise exception 'MEDIA_NOT_FOUND'; end if;
   if exists(select 1 from subscriptions.gallery_preview_revisions where media_id=p_media_id and state='pending') then raise exception 'PREVIEW_REVISION_PENDING'; end if;
   -- Original uses gallery entity linkage in the existing registry; preview
   -- uses media linkage. Match exact registered paths, not a prefix scan.
   select array_agg(o.object_id order by o.object_id) into ids from subscriptions.storage_objects o
   where o.photographer_id=v_pid and o.provider='r2' and o.bucket_name='lensflow-v2-private-media' and o.state='retained'
   and ((o.purpose='original' and o.entity_id=p_gallery_id and o.object_key=m.storage_path)
     or (o.purpose='preview' and o.entity_id=p_media_id and o.object_key=m.thumbnail_path));
   if coalesce(cardinality(ids),0)<>(case when m.thumbnail_path is null then 1 else 2 end) then raise exception 'MEDIA_REGISTRY_INCOMPLETE'; end if;
   if exists(select 1 from public.media other where other.media_id<>p_media_id and (other.storage_path=m.storage_path or other.thumbnail_path=m.storage_path or (m.thumbnail_path is not null and (other.storage_path=m.thumbnail_path or other.thumbnail_path=m.thumbnail_path)))) then raise exception 'MEDIA_REGISTRY_CONFLICT'; end if;
   select coalesce(array_agg(o.object_id order by o.object_id),'{}'::uuid[]) into backups from subscriptions.storage_objects o
   where o.photographer_id=v_pid and o.provider='r2' and o.bucket_name='lensflow-v2-private-media' and o.state='retained' and o.purpose='preview_backup' and o.entity_id=p_media_id;
   ids:=ids||backups;
   insert into subscriptions.gallery_media_deletions(media_id,photographer_id,gallery_id,object_ids) values(p_media_id,v_pid,p_gallery_id,ids) returning * into d;
   update subscriptions.storage_objects set state='pending_delete' where object_id=any(ids);
   -- Withdraw the media row first, preventing new signatures. Foreign keys
   -- retain existing behavior (favorites cascade; portfolio source set null).
   delete from public.media where media_id=p_media_id and photographer_id=v_pid and gallery_id=p_gallery_id;
 elsif not found then raise exception 'MEDIA_NOT_FOUND';
 end if;
 if p_action not in ('begin','complete') then raise exception 'INVALID_DELETE_ACTION'; end if;
 if p_action='complete' and d.completed_at is null then
   if (select count(*) from subscriptions.storage_objects where object_id=any(d.object_ids) and photographer_id=v_pid and state='pending_delete')<>cardinality(d.object_ids) then raise exception 'MEDIA_REGISTRY_INCOMPLETE'; end if;
   -- Trusted server calls complete only after HEAD confirms each absence.
   update subscriptions.storage_objects set state='deleted',deleted_at=clock_timestamp() where object_id=any(d.object_ids) and photographer_id=v_pid;
   update subscriptions.gallery_media_deletions set completed_at=clock_timestamp() where media_id=p_media_id returning * into d;
 end if;
 select coalesce(jsonb_agg(o.object_key order by o.object_key),'[]'::jsonb) into paths from subscriptions.storage_objects o
 where o.object_id=any(d.object_ids) and o.photographer_id=v_pid and o.state='pending_delete';
 return jsonb_build_object('media_id',d.media_id,'completed',d.completed_at is not null,'paths',paths);
end;
$$;

