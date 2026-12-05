-- V2.3.7: durable allocation and object classification for website, portfolio
-- and service assets. Internal foundation only; no runtime or browser grants.
-- Drafts are private. Published derivatives require separate explicit approval.
alter table subscriptions.storage_objects drop constraint storage_objects_purpose_check;
alter table subscriptions.storage_objects add constraint storage_objects_purpose_check
 check(purpose in ('original','preview','preview_backup','website','portfolio','service','staging','draft'));
alter table subscriptions.storage_objects drop constraint storage_objects_check2;
alter table subscriptions.storage_objects add constraint storage_objects_provider_bucket_purpose_check check (
 (provider='r2' and (
  (bucket_name='lensflow-v2-private-media' and purpose in ('original','preview','preview_backup','staging','draft'))
  or (bucket_name='lensflow-v2-public-media' and purpose in ('website','portfolio','service'))
 )) or (provider='supabase' and (
  (bucket_name='client-media' and purpose in ('original','preview','preview_backup'))
  or (bucket_name='photographer-website-media' and purpose='website')
  or (bucket_name='portfolio-media' and purpose='portfolio')
  or (bucket_name='service-media' and purpose='service')
 ))
);

create table subscriptions.public_media_assets (
 asset_id uuid primary key default gen_random_uuid(),
 photographer_id uuid not null references public.photographer_profiles(photographer_id) on delete restrict,
 slot text not null check(slot in ('hero','about','logo','profile','portfolio','service')),
 operation_key uuid not null,
 -- Entity attachment and live publication will be a separate transaction.
 -- No public URL or source-gallery original is stored here.
 state text not null default 'allocated' check(state in ('allocated','writing','draft','deleting','deleted')),
 draft_key text not null unique,
 byte_size bigint not null check(byte_size between 1 and 5242880),
 content_sha256 text not null check(content_sha256 ~ '^[0-9a-f]{64}$'),
 object_id uuid unique references subscriptions.storage_objects(object_id),
 created_at timestamptz not null default clock_timestamp(),
 updated_at timestamptz not null default clock_timestamp(),
 unique(photographer_id,operation_key),
 check(state not in ('draft','deleting') or object_id is not null)
);
create index public_media_assets_tenant_state_idx on subscriptions.public_media_assets(photographer_id,state);
alter table subscriptions.public_media_assets enable row level security;
revoke all on subscriptions.public_media_assets from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime;

create or replace function subscriptions.reserved_storage_bytes(p_photographer_id uuid)
returns bigint language sql stable set search_path='' as $$
 select (coalesce((select sum(case when state in ('reserved','finalizing') then byte_size*2+preview_bytes
 when state in ('committed_cleanup','cancelled_cleanup') then byte_size+preview_bytes else 0 end)
 from subscriptions.upload_reservations where photographer_id=p_photographer_id),0)
 +coalesce((select sum(byte_size) from subscriptions.gallery_preview_revisions where photographer_id=p_photographer_id and state='pending'),0)
 +coalesce((select sum(byte_size) from subscriptions.public_media_assets where photographer_id=p_photographer_id and state in ('allocated','writing')),0))::bigint;
$$;

-- Invoker functions intentionally owner-only until the application transport
-- and complete inventory cutover are implemented. No direct client writes.
create function subscriptions.allocate_public_media_draft(p_pid uuid,p_slot text,p_operation_key uuid,p_size bigint,p_sha256 text)
returns subscriptions.public_media_assets language plpgsql set search_path='' as $$
declare a subscriptions.public_media_assets%rowtype; v_id uuid:=gen_random_uuid();
begin
 if p_pid is null or p_operation_key is null or p_slot is null or p_slot not in ('hero','about','logo','profile','portfolio','service')
 or p_size is null or p_size not between 1 and 5242880 or p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' then raise exception 'INVALID_PUBLIC_MEDIA'; end if;
 perform subscriptions.lock_resource_usage(p_pid);
 if not exists(select 1 from subscriptions.storage_inventory_state where photographer_id=p_pid)
 or exists(select 1 from subscriptions.gallery_storage_pilots where photographer_id=p_pid and enabled) then raise exception 'STORAGE_INVENTORY_UNVERIFIED'; end if;
 select * into a from subscriptions.public_media_assets where photographer_id=p_pid and operation_key=p_operation_key;
 if found then
  if a.slot<>p_slot or a.byte_size<>p_size or a.content_sha256<>p_sha256 then raise exception 'RESERVATION_OPERATION_CONFLICT'; end if;
  return a;
 end if;
 if subscriptions.registered_storage_bytes(p_pid)::numeric+subscriptions.reserved_storage_bytes(p_pid)::numeric+p_size>subscriptions.quota_limit(p_pid,'storage_bytes')
 then raise exception using errcode='P0001',message='SUBSCRIPTION_QUOTA_EXCEEDED',detail='storage_bytes'; end if;
 insert into subscriptions.public_media_assets(asset_id,photographer_id,slot,operation_key,draft_key,byte_size,content_sha256)
 values(v_id,p_pid,p_slot,p_operation_key,p_pid::text||'/drafts/'||p_slot||'/'||v_id::text||'.webp',p_size,p_sha256) returning * into a;
 return a;
end $$;
revoke all on function subscriptions.allocate_public_media_draft(uuid,text,uuid,bigint,text) from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime;

create function subscriptions.claim_public_media_draft(p_pid uuid,p_asset_id uuid)
returns subscriptions.public_media_assets language plpgsql set search_path='' as $$
declare a subscriptions.public_media_assets%rowtype;
begin
 perform subscriptions.lock_resource_usage(p_pid);
 if not exists(select 1 from subscriptions.storage_inventory_state where photographer_id=p_pid)
 or exists(select 1 from subscriptions.gallery_storage_pilots where photographer_id=p_pid and enabled) then raise exception 'STORAGE_INVENTORY_UNVERIFIED'; end if;
 update subscriptions.public_media_assets set state='writing',updated_at=clock_timestamp()
 where photographer_id=p_pid and asset_id=p_asset_id and state='allocated' returning * into a;
 if not found then raise exception 'DRAFT_NOT_WRITABLE'; end if;
 return a;
end $$;
revoke all on function subscriptions.claim_public_media_draft(uuid,uuid) from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime;

create function subscriptions.commit_public_media_draft(p_pid uuid,p_asset_id uuid,p_size bigint,p_sha256 text,p_etag text)
returns subscriptions.public_media_assets language plpgsql set search_path='' as $$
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
 update subscriptions.public_media_assets set state='draft',object_id=v_object,updated_at=clock_timestamp() where asset_id=p_asset_id returning * into a;
 return a;
end $$;
revoke all on function subscriptions.commit_public_media_draft(uuid,uuid,bigint,text,text) from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime;

-- Offline only: caller must drain writers and verify exact allocated object
-- absence before completion. A writing allocation stays reserved until then.
create function subscriptions.remove_public_media_draft(p_pid uuid,p_asset_id uuid,p_action text)
returns subscriptions.public_media_assets language plpgsql set search_path='' as $$
declare a subscriptions.public_media_assets%rowtype;
begin
 perform subscriptions.lock_resource_usage(p_pid);
 select * into a from subscriptions.public_media_assets where photographer_id=p_pid and asset_id=p_asset_id;
 if not found then raise exception 'DRAFT_NOT_FOUND'; end if;
 if p_action not in ('begin','complete','inspect') or p_action is null then raise exception 'INVALID_DRAFT_ACTION'; end if;
 if a.state='deleted' or p_action='inspect' then return a; end if;
 if p_action='begin' then
   -- For uncommitted writes retain state and liability, and block new claims.
   if a.state='allocated' then update subscriptions.public_media_assets set state='writing',updated_at=clock_timestamp() where asset_id=p_asset_id returning * into a; end if;
   if a.state='draft' then
     update subscriptions.storage_objects set state='pending_delete' where object_id=a.object_id and state='retained';
     update subscriptions.public_media_assets set state='deleting',updated_at=clock_timestamp() where asset_id=p_asset_id returning * into a;
   end if;
   return a;
 end if;
 if a.state not in ('writing','deleting') then raise exception 'DRAFT_CLEANUP_UNVERIFIED'; end if;
 if a.object_id is not null then
   update subscriptions.storage_objects set state='deleted',deleted_at=clock_timestamp() where object_id=a.object_id and state='pending_delete';
   if not found then raise exception 'DRAFT_CLEANUP_UNVERIFIED'; end if;
 end if;
 update subscriptions.public_media_assets set state='deleted',updated_at=clock_timestamp() where asset_id=p_asset_id returning * into a;
 return a;
end $$;
revoke all on function subscriptions.remove_public_media_draft(uuid,uuid,text) from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime;
