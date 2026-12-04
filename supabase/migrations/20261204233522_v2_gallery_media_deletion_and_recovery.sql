-- V2.3.6b: durable, retryable private media removal and operator recovery.
-- No live object deletion or inventory attestation in this migration.
create table subscriptions.gallery_media_deletions (
 media_id uuid primary key,
 photographer_id uuid not null references public.photographer_profiles(photographer_id) on delete restrict,
 gallery_id uuid not null,
 object_ids uuid[] not null check(cardinality(object_ids)>0),
 created_at timestamptz not null default clock_timestamp(),
 completed_at timestamptz
);
alter table subscriptions.gallery_media_deletions enable row level security;
revoke all on subscriptions.gallery_media_deletions from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime;
create index gallery_media_deletions_gallery_idx on subscriptions.gallery_media_deletions(photographer_id,gallery_id) where completed_at is null;

-- Prevent removing a gallery while reserved or pending bytes still require
-- a gallery-scoped reconciliation context. Serialize with reserve and claim.
create function subscriptions.guard_gallery_storage_removal() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 perform subscriptions.lock_resource_usage(old.photographer_id);
 if exists(select 1 from subscriptions.upload_reservations r where r.gallery_id=old.gallery_id and r.photographer_id=old.photographer_id and r.state not in ('completed','cancelled'))
 or exists(select 1 from subscriptions.gallery_media_deletions d where d.gallery_id=old.gallery_id and d.photographer_id=old.photographer_id and d.completed_at is null)
 or exists(select 1 from public.media m where m.gallery_id=old.gallery_id and m.photographer_id=old.photographer_id and m.storage_provider='r2') then
   raise exception 'GALLERY_STORAGE_PENDING';
 end if;
 return old;
end;
$$;
revoke all on function subscriptions.guard_gallery_storage_removal() from public,anon,authenticated,service_role;
create trigger guard_gallery_storage_removal before delete on public.galleries for each row execute function subscriptions.guard_gallery_storage_removal();

-- Runtime identity is supplied only by the verified Express session. The
-- dedicated credential is trusted, not a client-selectable role or RPC.
create function subscriptions.gallery_delete_runtime(p_user_id uuid,p_gallery_id uuid,p_media_id uuid,p_action text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_pid uuid; m public.media%rowtype; d subscriptions.gallery_media_deletions%rowtype; ids uuid[]; paths jsonb;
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
   -- Original uses gallery entity linkage in the existing registry; preview
   -- uses media linkage. Match exact registered paths, not a prefix scan.
   select array_agg(o.object_id order by o.object_id) into ids from subscriptions.storage_objects o
   where o.photographer_id=v_pid and o.provider='r2' and o.bucket_name='lensflow-v2-private-media' and o.state='retained'
   and ((o.purpose='original' and o.entity_id=p_gallery_id and o.object_key=m.storage_path)
     or (o.purpose='preview' and o.entity_id=p_media_id and o.object_key=m.thumbnail_path));
   if coalesce(cardinality(ids),0)<>(case when m.thumbnail_path is null then 1 else 2 end) then raise exception 'MEDIA_REGISTRY_INCOMPLETE'; end if;
   if exists(select 1 from public.media other where other.media_id<>p_media_id and (other.storage_path=m.storage_path or other.thumbnail_path=m.storage_path or (m.thumbnail_path is not null and (other.storage_path=m.thumbnail_path or other.thumbnail_path=m.thumbnail_path)))) then raise exception 'MEDIA_REGISTRY_CONFLICT'; end if;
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
revoke all on function subscriptions.gallery_delete_runtime(uuid,uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function subscriptions.gallery_delete_runtime(uuid,uuid,uuid,text) to lensflow_v2_gallery_runtime;

-- Explicit operator recovery only. Caller must stop/drain upload writers and
-- establish provider requests cannot still complete, not merely wait a timer.
-- Reserved/finalizing liabilities stay fully charged until physical absence.
alter table subscriptions.upload_reservations add column recovery_started_at timestamptz;
create function subscriptions.guard_recovering_upload() returns trigger
language plpgsql set search_path='' as $$
begin
 if old.recovery_started_at is not null and new.state not in ('cancelled','completed') then
   raise exception 'RESERVATION_RECOVERY_IN_PROGRESS';
 end if;
 return new;
end;
$$;
revoke all on function subscriptions.guard_recovering_upload() from public,anon,authenticated,service_role;
create trigger guard_recovering_upload before update on subscriptions.upload_reservations for each row execute function subscriptions.guard_recovering_upload();

create function subscriptions.gallery_recovery_runtime(p_reservation_id uuid,p_action text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r subscriptions.upload_reservations%rowtype; v_pid uuid; paths jsonb;
begin
 select photographer_id into v_pid from subscriptions.upload_reservations where reservation_id=p_reservation_id;
 if not found then raise exception 'RESERVATION_NOT_FOUND'; end if;
 perform subscriptions.lock_resource_usage(v_pid);
 select * into r from subscriptions.upload_reservations where reservation_id=p_reservation_id;
 if p_action not in ('inspect','begin','complete') then raise exception 'INVALID_RECOVERY_ACTION'; end if;
 if r.state in ('completed','cancelled') then return jsonb_build_object('state',r.state,'paths','[]'::jsonb,'eligible',true); end if;
 if p_action<>'inspect' and clock_timestamp()<r.cleanup_after then raise exception 'RESERVATION_CLEANUP_UNVERIFIED'; end if;
 paths:=jsonb_build_array(r.staging_key);
 if r.state='finalizing' then
   -- Never remove canonical files from a recorded committed reservation.
   if exists(select 1 from subscriptions.storage_objects o where o.provider='r2' and o.bucket_name='lensflow-v2-private-media' and (o.object_key=r.final_key or (r.media_id is not null and o.object_key=r.photographer_id::text||'/'||r.gallery_id::text||'/previews/'||r.media_id::text||'.webp'))) then raise exception 'RECOVERY_REGISTRY_CONFLICT'; end if;
   paths:=paths||jsonb_build_array(r.final_key);
   if r.media_id is not null then paths:=paths||jsonb_build_array(r.photographer_id::text||'/'||r.gallery_id::text||'/previews/'||r.media_id::text||'.webp'); end if;
 end if;
 if p_action='begin' and r.recovery_started_at is null then
   update subscriptions.upload_reservations set recovery_started_at=clock_timestamp() where reservation_id=p_reservation_id returning * into r;
 elsif p_action='complete' then
   if r.recovery_started_at is null then raise exception 'RESERVATION_RECOVERY_REQUIRED'; end if;
   -- Trusted offline operator has confirmed every listed key absent and
   -- the prior writers drained. No elapsed-time-only release.
   update subscriptions.upload_reservations set state=case when r.state='committed_cleanup' then 'completed' else 'cancelled' end,
     updated_at=clock_timestamp() where reservation_id=p_reservation_id returning * into r;
   paths:='[]'::jsonb;
 end if;
 return jsonb_build_object('state',r.state,'paths',paths,'eligible',clock_timestamp()>=r.cleanup_after,'recovery_started',r.recovery_started_at is not null);
end;
$$;
revoke all on function subscriptions.gallery_recovery_runtime(uuid,text) from public,anon,authenticated,service_role;
grant execute on function subscriptions.gallery_recovery_runtime(uuid,text) to lensflow_v2_gallery_runtime;
