-- V2.3.5: internal private gallery original reservations.
create table subscriptions.upload_reservations (
 reservation_id uuid primary key default gen_random_uuid(),
 photographer_id uuid not null references public.photographer_profiles(photographer_id) on delete restrict,
 gallery_id uuid not null,
 operation_key uuid not null,
 byte_size bigint not null check(byte_size between 1 and 262144000),
 content_type text not null check(content_type in ('image/jpeg','image/png','image/webp','video/mp4','video/quicktime','video/webm')),
 staging_key text not null unique,
 final_key text not null unique,
 state text not null default 'reserved' check(state in ('reserved','finalizing','committed_cleanup','cancelled_cleanup','completed','cancelled')),
 created_at timestamptz not null,
 sign_until timestamptz not null,
 finalize_until timestamptz not null,
 cleanup_after timestamptz not null,
 finalized_object_id uuid unique references subscriptions.storage_objects(object_id),
 updated_at timestamptz not null,
 unique(photographer_id,operation_key),
 check(sign_until>created_at and finalize_until>sign_until and cleanup_after>=finalize_until),
 check((state in ('committed_cleanup','completed'))=(finalized_object_id is not null))
);
create index upload_reservations_tenant_state_idx on subscriptions.upload_reservations(photographer_id,state);
alter table subscriptions.upload_reservations enable row level security;
revoke all on subscriptions.upload_reservations from public,anon,authenticated,service_role;
comment on table subscriptions.upload_reservations is 'Owner-only reservation lifecycle; interrupted finalization retains capacity for explicit recovery. No expiry-triggered release.';

create function subscriptions.reserved_storage_bytes(p_photographer_id uuid)
returns bigint language sql stable set search_path='' as $$
 select coalesce(sum(case when state in ('reserved','finalizing') then byte_size*2
 when state in ('committed_cleanup','cancelled_cleanup') then byte_size else 0 end),0)::bigint
 from subscriptions.upload_reservations where photographer_id=p_photographer_id;
$$;
revoke all on function subscriptions.reserved_storage_bytes(uuid) from public,anon,authenticated,service_role;

create function subscriptions.reserve_gallery_upload(p_photographer_id uuid,p_gallery_id uuid,p_operation_key uuid,p_size bigint,p_type text)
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
 select * into v_row from subscriptions.upload_reservations where photographer_id=p_photographer_id and operation_key=p_operation_key;
 if found then
   if v_row.gallery_id<>p_gallery_id or v_row.byte_size<>p_size or v_row.content_type<>p_type then raise exception 'RESERVATION_OPERATION_CONFLICT'; end if;
   return v_row;
 end if;
 if not exists(select 1 from subscriptions.storage_inventory_state where photographer_id=p_photographer_id) then raise exception 'STORAGE_INVENTORY_UNVERIFIED'; end if;
 if p_type like 'video/%' and not subscriptions.feature_enabled(p_photographer_id,'video_galleries') then raise exception 'SUBSCRIPTION_FEATURE_UNAVAILABLE'; end if;
 v_limit:=subscriptions.quota_limit(p_photographer_id,'storage_bytes');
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

create function subscriptions.claim_gallery_upload(p_photographer_id uuid,p_reservation_id uuid)
returns subscriptions.upload_reservations language plpgsql set search_path='' as $$
declare v_row subscriptions.upload_reservations%rowtype;
begin
 perform subscriptions.lock_resource_usage(p_photographer_id);
 select * into v_row from subscriptions.upload_reservations where photographer_id=p_photographer_id and reservation_id=p_reservation_id;
 if not found then raise exception 'RESERVATION_NOT_FOUND'; end if;
 if v_row.state<>'reserved' or clock_timestamp()>=v_row.finalize_until then raise exception 'RESERVATION_NOT_FINALIZABLE'; end if;
 if not exists(select 1 from public.galleries where gallery_id=v_row.gallery_id and photographer_id=p_photographer_id) then raise exception 'GALLERY_NOT_FOUND'; end if;
 if not exists(select 1 from subscriptions.storage_inventory_state where photographer_id=p_photographer_id) then raise exception 'STORAGE_INVENTORY_UNVERIFIED'; end if;
 if v_row.content_type like 'video/%' and not subscriptions.feature_enabled(p_photographer_id,'video_galleries') then raise exception 'SUBSCRIPTION_FEATURE_UNAVAILABLE'; end if;
 update subscriptions.upload_reservations set state='finalizing',updated_at=clock_timestamp() where reservation_id=p_reservation_id returning * into v_row;
 return v_row;
end;
$$;
revoke all on function subscriptions.claim_gallery_upload(uuid,uuid) from public,anon,authenticated,service_role;

-- Metadata is trusted provider evidence, never browser-supplied.
create function subscriptions.commit_gallery_upload(p_photographer_id uuid,p_reservation_id uuid,p_size bigint,p_type text,p_etag text)
returns subscriptions.upload_reservations language plpgsql set search_path='' as $$
declare v_row subscriptions.upload_reservations%rowtype; v_object uuid; v_now timestamptz;
begin
 perform subscriptions.lock_resource_usage(p_photographer_id);
 select * into v_row from subscriptions.upload_reservations where photographer_id=p_photographer_id and reservation_id=p_reservation_id;
 if not found then raise exception 'RESERVATION_NOT_FOUND'; end if;
 if p_size is distinct from v_row.byte_size or p_type is distinct from v_row.content_type or p_etag is null or length(btrim(p_etag)) not between 1 and 255 then raise exception 'UPLOAD_METADATA_MISMATCH'; end if;
 if v_row.state in ('committed_cleanup','completed') then
   if not exists(select 1 from subscriptions.storage_objects where object_id=v_row.finalized_object_id and provider_etag=p_etag) then raise exception 'UPLOAD_METADATA_MISMATCH'; end if;
   return v_row;
 end if;
 if v_row.state<>'finalizing' then raise exception 'RESERVATION_NOT_FINALIZABLE'; end if;
 if not exists(select 1 from public.galleries where gallery_id=v_row.gallery_id and photographer_id=p_photographer_id) then raise exception 'GALLERY_NOT_FOUND'; end if;
 v_now:=clock_timestamp();
 insert into subscriptions.storage_objects(photographer_id,provider,bucket_name,object_key,purpose,entity_id,byte_size,content_type,provider_etag,verified_at)
 values(p_photographer_id,'r2','lensflow-v2-private-media',v_row.final_key,'original',v_row.gallery_id,p_size,p_type,p_etag,v_now) returning object_id into v_object;
 update subscriptions.upload_reservations set state='committed_cleanup',finalized_object_id=v_object,updated_at=v_now where reservation_id=p_reservation_id returning * into v_row;
 return v_row;
end;
$$;
revoke all on function subscriptions.commit_gallery_upload(uuid,uuid,bigint,text,text) from public,anon,authenticated,service_role;

create function subscriptions.cancel_gallery_upload(p_photographer_id uuid,p_reservation_id uuid)
returns subscriptions.upload_reservations language plpgsql set search_path='' as $$
declare v_row subscriptions.upload_reservations%rowtype;
begin
 perform subscriptions.lock_resource_usage(p_photographer_id);
 select * into v_row from subscriptions.upload_reservations where photographer_id=p_photographer_id and reservation_id=p_reservation_id;
 if not found then raise exception 'RESERVATION_NOT_FOUND'; end if;
 if v_row.state in ('cancelled_cleanup','cancelled') then return v_row; end if;
 if v_row.state<>'reserved' then raise exception 'RESERVATION_NOT_CANCELLABLE'; end if;
 update subscriptions.upload_reservations set state='cancelled_cleanup',updated_at=clock_timestamp() where reservation_id=p_reservation_id returning * into v_row;
 return v_row;
end;
$$;
revoke all on function subscriptions.cancel_gallery_upload(uuid,uuid) from public,anon,authenticated,service_role;

-- Time gate is necessary but not sufficient. Trusted operator must establish
-- no in-flight signed PUT can recreate staging, and verify provider absence.
create function subscriptions.release_gallery_upload(p_photographer_id uuid,p_reservation_id uuid,p_drained_and_absent boolean)
returns subscriptions.upload_reservations language plpgsql set search_path='' as $$
declare v_row subscriptions.upload_reservations%rowtype;
begin
 perform subscriptions.lock_resource_usage(p_photographer_id);
 select * into v_row from subscriptions.upload_reservations where photographer_id=p_photographer_id and reservation_id=p_reservation_id;
 if not found then raise exception 'RESERVATION_NOT_FOUND'; end if;
 if v_row.state in ('completed','cancelled') then return v_row; end if;
 if v_row.state not in ('committed_cleanup','cancelled_cleanup') or clock_timestamp()<v_row.cleanup_after or p_drained_and_absent is distinct from true then raise exception 'RESERVATION_CLEANUP_UNVERIFIED'; end if;
 update subscriptions.upload_reservations set state=case when v_row.state='committed_cleanup' then 'completed' else 'cancelled' end,updated_at=clock_timestamp() where reservation_id=p_reservation_id returning * into v_row;
 return v_row;
end;
$$;
revoke all on function subscriptions.release_gallery_upload(uuid,uuid,boolean) from public,anon,authenticated,service_role;

create or replace function subscriptions.storage_usage_snapshot(p_photographer_id uuid)
returns jsonb language plpgsql stable set search_path='' as $$
declare v_registered bigint; v_reserved bigint; v_inventory subscriptions.storage_inventory_state%rowtype;
begin
 if p_photographer_id is null or not exists(select 1 from public.photographer_profiles where photographer_id=p_photographer_id) then raise exception using errcode='42501',message='PHOTOGRAPHER_REQUIRED'; end if;
 v_registered:=subscriptions.registered_storage_bytes(p_photographer_id);
 v_reserved:=subscriptions.reserved_storage_bytes(p_photographer_id);
 select * into v_inventory from subscriptions.storage_inventory_state where photographer_id=p_photographer_id;
 if found then
   return jsonb_build_object('measurement_status','verified','committed_bytes',v_registered,'reserved_bytes',v_reserved,'measured_at',v_inventory.verified_at,'provider',v_inventory.provider,'registered_bytes',v_registered,'inventory_verified_at',v_inventory.verified_at);
 end if;
 return jsonb_build_object('measurement_status','unmeasured','committed_bytes',null,'reserved_bytes',null,'measured_at',null,'provider',null,'registered_bytes',v_registered,'inventory_verified_at',null);
end;
$$;
revoke all on function subscriptions.storage_usage_snapshot(uuid) from public,anon,authenticated,service_role;
comment on function subscriptions.storage_usage_snapshot(uuid) is 'Measured total only after trusted complete-inventory attestation; reservations include temporary copy liabilities. No marker seeded.';
