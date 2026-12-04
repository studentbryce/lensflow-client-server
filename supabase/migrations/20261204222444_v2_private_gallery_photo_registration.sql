-- V2.3.6: atomic photo + watermarked preview registration foundation.
-- No inventory attestation, login role, HTTP upload route or public grant.
alter table public.media add column storage_provider text not null default 'supabase' check(storage_provider in ('supabase','r2'));
alter table subscriptions.upload_reservations add column preview_bytes bigint not null default 0 check(preview_bytes between 0 and 10485760);
alter table subscriptions.upload_reservations add column media_id uuid unique;
-- Legacy users must not manufacture or modify R2 metadata. The trusted
-- owner-only registration transaction is the only writer in this checkpoint.
create function subscriptions.guard_r2_media() returns trigger
language plpgsql set search_path='' as $$
begin
 if current_user<>'postgres' then
   if tg_op='INSERT' then
     if new.storage_provider='r2' then raise exception 'R2_MEDIA_REQUIRES_TRUSTED_WRITER'; end if;
   elsif tg_op='UPDATE' then
     if old.storage_provider='r2' or new.storage_provider='r2' then raise exception 'R2_MEDIA_REQUIRES_TRUSTED_WRITER'; end if;
   elsif old.storage_provider='r2' then raise exception 'R2_MEDIA_REQUIRES_TRUSTED_WRITER';
   end if;
 end if;
 if tg_op='DELETE' then return old; end if;
 return new;
end;
$$;
revoke all on function subscriptions.guard_r2_media() from public,anon,authenticated,service_role;
create trigger guard_r2_media before insert or update or delete on public.media for each row execute function subscriptions.guard_r2_media();

create or replace function subscriptions.reserved_storage_bytes(p_photographer_id uuid)
returns bigint language sql stable set search_path='' as $$
 select coalesce(sum(case when state in ('reserved','finalizing') then byte_size*2+preview_bytes
 when state in ('committed_cleanup','cancelled_cleanup') then byte_size+preview_bytes else 0 end),0)::bigint
 from subscriptions.upload_reservations where photographer_id=p_photographer_id;
$$;
revoke all on function subscriptions.reserved_storage_bytes(uuid) from public,anon,authenticated,service_role;

create function subscriptions.claim_gallery_photo(p_photographer_id uuid,p_reservation_id uuid,p_preview_bytes bigint)
returns subscriptions.upload_reservations language plpgsql set search_path='' as $$
declare r subscriptions.upload_reservations%rowtype;
begin
 if p_preview_bytes is null or p_preview_bytes not between 1 and 10485760 then raise exception 'INVALID_PREVIEW_SIZE'; end if;
 -- claim_gallery_upload uses the shared tenant revision lock. All changes
 -- below are in that transaction and roll back if preview quota is unavailable.
 r:=subscriptions.claim_gallery_upload(p_photographer_id,p_reservation_id);
 if r.content_type not like 'image/%' then raise exception 'PHOTO_REQUIRED'; end if;
 if subscriptions.registered_storage_bytes(p_photographer_id)::numeric+subscriptions.reserved_storage_bytes(p_photographer_id)::numeric+p_preview_bytes>subscriptions.quota_limit(p_photographer_id,'storage_bytes') then
   raise exception using errcode='P0001',message='SUBSCRIPTION_QUOTA_EXCEEDED',detail='storage_bytes';
 end if;
 update subscriptions.upload_reservations set preview_bytes=p_preview_bytes,media_id=gen_random_uuid(),updated_at=clock_timestamp()
 where reservation_id=p_reservation_id returning * into r;
 return r;
end;
$$;
revoke all on function subscriptions.claim_gallery_photo(uuid,uuid,bigint) from public,anon,authenticated,service_role;

create function subscriptions.commit_gallery_photo(p_photographer_id uuid,p_reservation_id uuid,p_file_name text,p_original_size bigint,p_original_type text,p_original_etag text,p_preview_size bigint,p_preview_etag text)
returns subscriptions.upload_reservations language plpgsql set search_path='' as $$
declare r subscriptions.upload_reservations%rowtype; v_path text;
begin
 perform subscriptions.lock_resource_usage(p_photographer_id);
 select * into r from subscriptions.upload_reservations where photographer_id=p_photographer_id and reservation_id=p_reservation_id;
 if not found then raise exception 'RESERVATION_NOT_FOUND'; end if;
 if r.state in ('committed_cleanup','completed') and r.media_id is not null then return r; end if;
 if r.state<>'finalizing' or r.media_id is null or r.preview_bytes<=0 or r.content_type not like 'image/%' then raise exception 'RESERVATION_NOT_FINALIZABLE'; end if;
 if p_file_name is null or length(btrim(p_file_name)) not between 1 and 255 or p_file_name ~ '[[:cntrl:]]' or
    p_preview_size is distinct from r.preview_bytes or p_preview_etag is null or length(btrim(p_preview_etag)) not between 1 and 255 then
    raise exception 'UPLOAD_METADATA_MISMATCH';
 end if;
 v_path:=p_photographer_id::text||'/'||r.gallery_id::text||'/previews/'||r.media_id::text||'.webp';
 -- Original registry row, preview registry row, business media row, and
 -- reservation conversion commit atomically. Any failure rolls all back.
 r:=subscriptions.commit_gallery_upload(p_photographer_id,p_reservation_id,p_original_size,p_original_type,p_original_etag);
 insert into subscriptions.storage_objects(photographer_id,provider,bucket_name,object_key,purpose,entity_id,byte_size,content_type,provider_etag,verified_at)
 values(p_photographer_id,'r2','lensflow-v2-private-media',v_path,'preview',r.media_id,p_preview_size,'image/webp',p_preview_etag,clock_timestamp());
 insert into public.media(media_id,gallery_id,photographer_id,file_name,storage_path,media_type,mime_type,file_size,thumbnail_path,is_downloadable,storage_provider)
 values(r.media_id,r.gallery_id,p_photographer_id,btrim(p_file_name),r.final_key,'image',p_original_type,p_original_size,v_path,true,'r2');
 update subscriptions.upload_reservations set preview_bytes=0,updated_at=clock_timestamp() where reservation_id=p_reservation_id returning * into r;
 return r;
end;
$$;
revoke all on function subscriptions.commit_gallery_photo(uuid,uuid,text,bigint,text,text,bigint,text) from public,anon,authenticated,service_role;
