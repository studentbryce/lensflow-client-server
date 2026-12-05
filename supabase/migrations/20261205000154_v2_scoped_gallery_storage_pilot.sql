-- V2.3.6c: bounded synthetic photo pilot. Never seed a full inventory marker.
create table subscriptions.gallery_storage_pilots (
 gallery_id uuid primary key,
 photographer_id uuid not null unique references public.photographer_profiles(photographer_id) on delete restrict,
 byte_limit bigint not null default 104857600 check(byte_limit between 1 and 104857600),
 enabled boolean not null default false,
 configured_at timestamptz not null default clock_timestamp()
);
alter table subscriptions.gallery_storage_pilots enable row level security;
revoke all on subscriptions.gallery_storage_pilots from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime;

-- This is deliberately a separate pilot allocation, not a complete tenant
-- inventory. Only the exact gallery and current synthetic identities qualify.
create function subscriptions.gallery_pilot_limit(p_photographer_id uuid,p_gallery_id uuid)
returns bigint language sql stable set search_path='' as $$
 select least(s.byte_limit,subscriptions.quota_limit(s.photographer_id,'storage_bytes'))
 from subscriptions.gallery_storage_pilots s
 join public.galleries g on g.gallery_id=s.gallery_id and g.photographer_id=s.photographer_id
 join public.photographer_profiles pp on pp.photographer_id=s.photographer_id
 join public.profiles p on p.user_id=pp.user_id and p.role='photographer'
 join auth.users au on au.id=pp.user_id
 join public.clients c on c.client_id=g.client_id
 join auth.users cu on cu.id=c.user_id
 where s.enabled and s.photographer_id=p_photographer_id and s.gallery_id=p_gallery_id
 and au.raw_app_meta_data->>'lensflow_test_fixture'='true'
 and cu.raw_app_meta_data->>'lensflow_test_fixture'='true';
$$;
revoke all on function subscriptions.gallery_pilot_limit(uuid,uuid) from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime;

-- The caller already holds the shared photographer quota lock. While a pilot
-- row is active, its photographer cannot use a broader inventory allowance.
-- The entire registered + reserved subtotal is conservatively charged to the
-- cap, including staging, finalizing copies, previews and pending deletions.
create function subscriptions.gallery_storage_admission_limit(p_photographer_id uuid,p_gallery_id uuid,p_type text)
returns bigint language plpgsql stable set search_path='' as $$
declare v_limit bigint;
begin
 if exists(select 1 from subscriptions.gallery_storage_pilots where photographer_id=p_photographer_id and enabled) then
   v_limit:=subscriptions.gallery_pilot_limit(p_photographer_id,p_gallery_id);
   if v_limit is null or p_type is null or p_type not in ('image/jpeg','image/png','image/webp') then
     raise exception 'GALLERY_PILOT_SCOPE_DENIED';
   end if;
   return v_limit;
 end if;
 if not exists(select 1 from subscriptions.storage_inventory_state where photographer_id=p_photographer_id) then
   raise exception 'STORAGE_INVENTORY_UNVERIFIED';
 end if;
 return subscriptions.quota_limit(p_photographer_id,'storage_bytes');
end;
$$;
revoke all on function subscriptions.gallery_storage_admission_limit(uuid,uuid,text) from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime;

-- Server-only, read-only status. No browser RPC or arbitrary pilot activation.
create function subscriptions.gallery_pilot_runtime(p_user_id uuid,p_gallery_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_pid uuid; v_limit bigint;
begin
 select pp.photographer_id into v_pid from public.photographer_profiles pp
 join public.galleries g on g.photographer_id=pp.photographer_id
 join public.profiles p on p.user_id=pp.user_id and p.role='photographer'
 where pp.user_id=p_user_id and g.gallery_id=p_gallery_id;
 if not found then return jsonb_build_object('enabled',false); end if;
 v_limit:=subscriptions.gallery_pilot_limit(v_pid,p_gallery_id);
 if v_limit is null then return jsonb_build_object('enabled',false); end if;
 return jsonb_build_object('enabled',true,'gallery_id',p_gallery_id,'limit_bytes',v_limit,
   'registered_bytes',subscriptions.registered_storage_bytes(v_pid),
   'reserved_bytes',subscriptions.reserved_storage_bytes(v_pid));
end;
$$;
revoke all on function subscriptions.gallery_pilot_runtime(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function subscriptions.gallery_pilot_runtime(uuid,uuid) to lensflow_v2_gallery_runtime;

create or replace function subscriptions.reserve_gallery_upload(p_photographer_id uuid,p_gallery_id uuid,p_operation_key uuid,p_size bigint,p_type text)
returns subscriptions.upload_reservations language plpgsql set search_path='' as $$
declare
 v_row subscriptions.upload_reservations%rowtype;
 v_id uuid:=gen_random_uuid();
 v_now timestamptz;
 v_ext text;
 v_limit bigint;
begin
 if p_photographer_id is null or p_gallery_id is null or p_operation_key is null or p_size is null or p_type is null then
   raise exception 'INVALID_UPLOAD_RESERVATION';
 end if;
 v_ext:=case p_type when 'image/jpeg' then 'jpg' when 'image/png' then 'png' when 'image/webp' then 'webp'
   when 'video/mp4' then 'mp4' when 'video/quicktime' then 'mov' when 'video/webm' then 'webm' end;
 if v_ext is null or p_size<=0 or p_size>(case when p_type like 'image/%' then 26214400 else 262144000 end) then
   raise exception 'INVALID_UPLOAD_RESERVATION';
 end if;
 perform subscriptions.lock_resource_usage(p_photographer_id);
 if not exists(select 1 from public.galleries where gallery_id=p_gallery_id and photographer_id=p_photographer_id) then raise exception 'GALLERY_NOT_FOUND'; end if;
 v_limit:=subscriptions.gallery_storage_admission_limit(p_photographer_id,p_gallery_id,p_type);
 select * into v_row from subscriptions.upload_reservations where photographer_id=p_photographer_id and operation_key=p_operation_key;
 if found then
   if v_row.gallery_id<>p_gallery_id or v_row.byte_size<>p_size or v_row.content_type<>p_type then raise exception 'RESERVATION_OPERATION_CONFLICT'; end if;
   return v_row;
 end if;
 if p_type like 'video/%' and not subscriptions.feature_enabled(p_photographer_id,'video_galleries') then raise exception 'SUBSCRIPTION_FEATURE_UNAVAILABLE'; end if;
 if subscriptions.registered_storage_bytes(p_photographer_id)::numeric+subscriptions.reserved_storage_bytes(p_photographer_id)::numeric+p_size::numeric*2>v_limit then
   raise exception using errcode='P0001',message='SUBSCRIPTION_QUOTA_EXCEEDED',detail='storage_bytes';
 end if;
 v_now:=clock_timestamp();
 insert into subscriptions.upload_reservations(reservation_id,photographer_id,gallery_id,operation_key,byte_size,content_type,staging_key,final_key,created_at,sign_until,finalize_until,cleanup_after,updated_at)
 values(v_id,p_photographer_id,p_gallery_id,p_operation_key,p_size,p_type,p_photographer_id::text||'/staging/'||v_id::text,
 p_photographer_id::text||'/'||p_gallery_id::text||'/'||v_id::text||'.'||v_ext,
 v_now,v_now+interval '15 minutes',v_now+interval '60 minutes',v_now+interval '75 minutes',v_now) returning * into v_row;
 return v_row;
end;
$$;
revoke all on function subscriptions.reserve_gallery_upload(uuid,uuid,uuid,bigint,text) from public,anon,authenticated,service_role;

create or replace function subscriptions.claim_gallery_upload(p_photographer_id uuid,p_reservation_id uuid)
returns subscriptions.upload_reservations language plpgsql set search_path='' as $$
declare v_row subscriptions.upload_reservations%rowtype;
begin
 perform subscriptions.lock_resource_usage(p_photographer_id);
 select * into v_row from subscriptions.upload_reservations where photographer_id=p_photographer_id and reservation_id=p_reservation_id;
 if not found then raise exception 'RESERVATION_NOT_FOUND'; end if;
 if v_row.state<>'reserved' or clock_timestamp()>=v_row.finalize_until then raise exception 'RESERVATION_NOT_FINALIZABLE'; end if;
 if not exists(select 1 from public.galleries where gallery_id=v_row.gallery_id and photographer_id=p_photographer_id) then raise exception 'GALLERY_NOT_FOUND'; end if;
 perform subscriptions.gallery_storage_admission_limit(p_photographer_id,v_row.gallery_id,v_row.content_type);
 if v_row.content_type like 'video/%' and not subscriptions.feature_enabled(p_photographer_id,'video_galleries') then raise exception 'SUBSCRIPTION_FEATURE_UNAVAILABLE'; end if;
 update subscriptions.upload_reservations set state='finalizing',updated_at=clock_timestamp() where reservation_id=p_reservation_id returning * into v_row;
 return v_row;
end;
$$;
revoke all on function subscriptions.claim_gallery_upload(uuid,uuid) from public,anon,authenticated,service_role;


create or replace function subscriptions.claim_gallery_photo(p_photographer_id uuid,p_reservation_id uuid,p_preview_bytes bigint)
returns subscriptions.upload_reservations language plpgsql set search_path='' as $$
declare r subscriptions.upload_reservations%rowtype;
begin
 if p_preview_bytes is null or p_preview_bytes not between 1 and 10485760 then raise exception 'INVALID_PREVIEW_SIZE'; end if;
 -- claim_gallery_upload uses the shared tenant revision lock. All changes
 -- below are in that transaction and roll back if preview quota is unavailable.
 r:=subscriptions.claim_gallery_upload(p_photographer_id,p_reservation_id);
 if r.content_type not like 'image/%' then raise exception 'PHOTO_REQUIRED'; end if;
 if subscriptions.registered_storage_bytes(p_photographer_id)::numeric+subscriptions.reserved_storage_bytes(p_photographer_id)::numeric+p_preview_bytes>subscriptions.gallery_storage_admission_limit(p_photographer_id,r.gallery_id,r.content_type) then
   raise exception using errcode='P0001',message='SUBSCRIPTION_QUOTA_EXCEEDED',detail='storage_bytes';
 end if;
 update subscriptions.upload_reservations set preview_bytes=p_preview_bytes,media_id=gen_random_uuid(),updated_at=clock_timestamp()
 where reservation_id=p_reservation_id returning * into r;
 return r;
end;
$$;
revoke all on function subscriptions.claim_gallery_photo(uuid,uuid,bigint) from public,anon,authenticated,service_role;


create or replace function subscriptions.gallery_preview_runtime(p_user_id uuid,p_gallery_id uuid,p_media_id uuid,p_action text,p_input jsonb)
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
   if not exists(select 1 from subscriptions.storage_objects where photographer_id=v_pid and provider='r2' and bucket_name='lensflow-v2-private-media' and purpose='preview' and entity_id=p_media_id and object_key=m.thumbnail_path and state='retained') then raise exception 'MEDIA_REGISTRY_INCOMPLETE'; end if;
   v_size:=(p_input->>'size')::bigint;
   if v_size is null or v_size not between 1 and 10485760 then raise exception 'INVALID_PREVIEW_SIZE'; end if;
   if exists(select 1 from subscriptions.gallery_preview_revisions where media_id=p_media_id and state='pending') then raise exception 'PREVIEW_REVISION_PENDING'; end if;
   if subscriptions.registered_storage_bytes(v_pid)::numeric+subscriptions.reserved_storage_bytes(v_pid)::numeric+v_size>subscriptions.gallery_storage_admission_limit(v_pid,p_gallery_id,m.mime_type) then raise exception using errcode='P0001',message='SUBSCRIPTION_QUOTA_EXCEEDED',detail='storage_bytes'; end if;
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


