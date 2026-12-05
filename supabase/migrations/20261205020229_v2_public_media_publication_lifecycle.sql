-- V2.3.7e: owner-only publication lifecycle. Public bucket MUST remain
-- nonpublic until delivery gating and cache invalidation are implemented.
create table subscriptions.public_media_publications (
 publication_id uuid primary key default gen_random_uuid(),
 photographer_id uuid not null references public.photographer_profiles(photographer_id) on delete restrict,
 asset_id uuid not null references subscriptions.public_media_assets(asset_id) on delete restrict,
 slot text not null check(slot in ('hero','about','logo','profile','portfolio','service')),
 entity_id uuid not null,
 operation_key uuid not null,
 replaces_id uuid references subscriptions.public_media_publications(publication_id),
 public_key text not null unique,
 byte_size bigint not null check(byte_size between 1 and 5242880),
 content_sha256 text not null check(content_sha256 ~ '^[0-9a-f]{64}$'),
 state text not null check(state in ('writing','live','retiring','abandoning','deleted')),
 object_id uuid unique references subscriptions.storage_objects(object_id),
 created_at timestamptz not null default clock_timestamp(),
 updated_at timestamptz not null default clock_timestamp(),
 unique(photographer_id,operation_key),
 check(state not in ('live','retiring') or object_id is not null),
 check(state not in ('writing','abandoning') or object_id is null)
);
create unique index public_media_one_live_idx on subscriptions.public_media_publications(photographer_id,slot,entity_id) where state='live';
create unique index public_media_one_writer_idx on subscriptions.public_media_publications(photographer_id,slot,entity_id) where state in ('writing','abandoning');
create index public_media_publication_asset_idx on subscriptions.public_media_publications(asset_id,state);
alter table subscriptions.public_media_publications enable row level security;
revoke all on subscriptions.public_media_publications from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime;

create or replace function subscriptions.reserved_storage_bytes(p_photographer_id uuid)
returns bigint language sql stable set search_path='' as $$
 select (coalesce((select sum(case when state in ('reserved','finalizing') then byte_size*2+preview_bytes
 when state in ('committed_cleanup','cancelled_cleanup') then byte_size+preview_bytes else 0 end)
 from subscriptions.upload_reservations where photographer_id=p_photographer_id),0)
 +coalesce((select sum(byte_size) from subscriptions.gallery_preview_revisions where photographer_id=p_photographer_id and state='pending'),0)
 +coalesce((select sum(byte_size) from subscriptions.public_media_assets where photographer_id=p_photographer_id and state in ('allocated','writing','abandoning')),0)
 +coalesce((select sum(byte_size) from subscriptions.public_media_publications where photographer_id=p_photographer_id and state in ('writing','abandoning')),0))::bigint;
$$;

-- Website visibility only. Active services may have a different authenticated
-- catalog audience later; this predicate does not grant that audience access.
create function subscriptions.public_media_target_visible(p_pid uuid,p_slot text,p_entity uuid)
returns boolean language sql stable set search_path='' as $$
 select exists(select 1 from public.photographer_profiles p
 where p.photographer_id=p_pid and p.published and case p_slot
 when 'hero' then exists(select 1 from public.website_settings w where w.photographer_id=p_pid and w.website_id=p_entity)
 when 'about' then exists(select 1 from public.website_content c join public.website_settings w on w.photographer_id=c.photographer_id where c.photographer_id=p_pid and c.content_id=p_entity and c.section='about' and c.published and w.show_about)
 when 'logo' then p_entity=p_pid
 when 'profile' then p_entity=p_pid
 when 'portfolio' then exists(select 1 from public.portfolio_items i join public.website_settings w on w.photographer_id=i.photographer_id where i.photographer_id=p_pid and i.portfolio_id=p_entity and i.published and w.show_portfolio)
 when 'service' then exists(select 1 from public.services s join public.website_settings w on w.photographer_id=s.photographer_id where s.photographer_id=p_pid and s.service_id=p_entity and s.is_active and w.show_services)
 else false end);
$$;
revoke all on function subscriptions.public_media_target_visible(uuid,text,uuid) from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime;

-- An explicit expected live version prevents stale replacement. No write
-- retry while a claim is outstanding: offline recovery must drain writers.
create function subscriptions.begin_public_media_publication(p_pid uuid,p_asset uuid,p_entity uuid,p_operation uuid,p_expected uuid,p_confirm boolean)
returns jsonb language plpgsql set search_path='' as $$
declare a subscriptions.public_media_assets%rowtype; r subscriptions.public_media_publications%rowtype; v_id uuid:=gen_random_uuid(); v_current uuid; v_etag text;
begin
 if p_confirm is distinct from true or p_pid is null or p_asset is null or p_entity is null or p_operation is null then raise exception 'PUBLICATION_CONFIRMATION_REQUIRED'; end if;
 perform subscriptions.lock_resource_usage(p_pid);
 if not exists(select 1 from subscriptions.storage_inventory_state where photographer_id=p_pid)
 or exists(select 1 from subscriptions.gallery_storage_pilots where photographer_id=p_pid and enabled) then raise exception 'STORAGE_INVENTORY_UNVERIFIED'; end if;
 select * into a from subscriptions.public_media_assets where asset_id=p_asset and photographer_id=p_pid and state='draft';
 if not found then raise exception 'DRAFT_NOT_FOUND'; end if;
 if not subscriptions.public_media_target_visible(p_pid,a.slot,p_entity) then raise exception 'PUBLICATION_TARGET_NOT_VISIBLE'; end if;
 select provider_etag into v_etag from subscriptions.storage_objects where object_id=a.object_id and photographer_id=p_pid and provider='r2' and bucket_name='lensflow-v2-private-media' and purpose='draft' and entity_id=a.asset_id and object_key=a.draft_key and byte_size=a.byte_size and content_type='image/webp' and state='retained';
 if v_etag is null then raise exception 'DRAFT_NOT_FOUND'; end if;
 select * into r from subscriptions.public_media_publications where photographer_id=p_pid and operation_key=p_operation;
 if found then
   if r.asset_id<>p_asset or r.entity_id<>p_entity or r.replaces_id is distinct from p_expected then raise exception 'RESERVATION_OPERATION_CONFLICT'; end if;
   if r.state<>'live' then raise exception 'PUBLICATION_RECONCILIATION_REQUIRED'; end if;
   return jsonb_build_object('publication',to_jsonb(r),'claimed',false);
 end if;
 select publication_id into v_current from subscriptions.public_media_publications where photographer_id=p_pid and slot=a.slot and entity_id=p_entity and state='live';
 if v_current is distinct from p_expected then raise exception 'PUBLICATION_STALE'; end if;
 if exists(select 1 from subscriptions.public_media_publications where photographer_id=p_pid and slot=a.slot and entity_id=p_entity and state in ('writing','abandoning')) then raise exception 'PUBLICATION_RECONCILIATION_REQUIRED'; end if;
 if subscriptions.registered_storage_bytes(p_pid)::numeric+subscriptions.reserved_storage_bytes(p_pid)::numeric+a.byte_size>subscriptions.quota_limit(p_pid,'storage_bytes') then
 raise exception using errcode='P0001',message='SUBSCRIPTION_QUOTA_EXCEEDED',detail='storage_bytes'; end if;
 insert into subscriptions.public_media_publications(publication_id,photographer_id,asset_id,slot,entity_id,operation_key,replaces_id,public_key,byte_size,content_sha256,state)
 values(v_id,p_pid,p_asset,a.slot,p_entity,p_operation,p_expected,p_pid::text||'/published/'||a.slot||'/'||p_entity::text||'/'||v_id::text||'.webp',a.byte_size,a.content_sha256,'writing') returning * into r;
 return jsonb_build_object('publication',to_jsonb(r),'claimed',true,'draft_key',a.draft_key,'draft_etag',v_etag);
end $$;
revoke all on function subscriptions.begin_public_media_publication(uuid,uuid,uuid,uuid,uuid,boolean) from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime;

create function subscriptions.commit_public_media_publication(p_pid uuid,p_publication uuid,p_size bigint,p_sha text,p_etag text)
returns subscriptions.public_media_publications language plpgsql set search_path='' as $$
declare r subscriptions.public_media_publications%rowtype; old subscriptions.public_media_publications%rowtype; v_object uuid; v_purpose text;
begin
 perform subscriptions.lock_resource_usage(p_pid);
 select * into r from subscriptions.public_media_publications where photographer_id=p_pid and publication_id=p_publication;
 if not found then raise exception 'PUBLICATION_NOT_FOUND'; end if;
 if r.byte_size is distinct from p_size or r.content_sha256 is distinct from p_sha or p_etag is null or length(btrim(p_etag)) not between 1 and 255 then raise exception 'UPLOAD_METADATA_MISMATCH'; end if;
 if r.state='live' then
  if not exists(select 1 from subscriptions.storage_objects where object_id=r.object_id and provider_etag=p_etag and state='retained') then raise exception 'UPLOAD_METADATA_MISMATCH'; end if;
  return r;
 end if;
 if r.state<>'writing' then raise exception 'PUBLICATION_RECONCILIATION_REQUIRED'; end if;
 if not subscriptions.public_media_target_visible(p_pid,r.slot,r.entity_id) then raise exception 'PUBLICATION_TARGET_NOT_VISIBLE'; end if;
 if not exists(select 1 from subscriptions.public_media_assets where asset_id=r.asset_id and photographer_id=p_pid and state='draft') then raise exception 'DRAFT_NOT_FOUND'; end if;
 select * into old from subscriptions.public_media_publications where photographer_id=p_pid and slot=r.slot and entity_id=r.entity_id and state='live';
 if old.publication_id is distinct from r.replaces_id then raise exception 'PUBLICATION_STALE'; end if;
 if old.publication_id is not null then
  update subscriptions.storage_objects set state='pending_delete' where object_id=old.object_id and state='retained';
  if not found then raise exception 'PUBLICATION_RECONCILIATION_REQUIRED'; end if;
  update subscriptions.public_media_publications set state='retiring',updated_at=clock_timestamp() where publication_id=old.publication_id;
 end if;
 v_purpose:=case when r.slot in ('portfolio','service') then r.slot else 'website' end;
 insert into subscriptions.storage_objects(photographer_id,provider,bucket_name,object_key,purpose,entity_id,byte_size,content_type,provider_etag,verified_at)
 values(p_pid,'r2','lensflow-v2-public-media',r.public_key,v_purpose,r.entity_id,p_size,'image/webp',p_etag,clock_timestamp()) returning object_id into v_object;
 update subscriptions.public_media_publications set state='live',object_id=v_object,updated_at=clock_timestamp() where publication_id=p_publication returning * into r;
 return r;
end $$;
revoke all on function subscriptions.commit_public_media_publication(uuid,uuid,bigint,text,text) from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime;

-- Current-version lookup, never an anonymous RPC. Future delivery must use
-- this predicate AND the relevant website/record attachment, not raw URLs.
create function subscriptions.current_public_media_publication(p_pid uuid,p_slot text,p_entity uuid)
returns subscriptions.public_media_publications language sql stable set search_path='' as $$
 select r.* from subscriptions.public_media_publications r join subscriptions.storage_objects o on o.object_id=r.object_id
 where r.photographer_id=p_pid and r.slot=p_slot and r.entity_id=p_entity and r.state='live'
 and o.photographer_id=p_pid and o.provider='r2' and o.bucket_name='lensflow-v2-public-media' and o.object_key=r.public_key and o.state='retained'
 and subscriptions.public_media_target_visible(p_pid,p_slot,p_entity);
$$;
revoke all on function subscriptions.current_public_media_publication(uuid,text,uuid) from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime;

-- Withdraw exact current version before physical deletion. If a replacement
-- is writing, first reconcile it; no concurrent writer may resurrect a slot.
create function subscriptions.withdraw_public_media_publication(p_pid uuid,p_publication uuid,p_confirm boolean)
returns subscriptions.public_media_publications language plpgsql set search_path='' as $$
declare r subscriptions.public_media_publications%rowtype;
begin
 if p_confirm is distinct from true then raise exception 'PUBLICATION_CONFIRMATION_REQUIRED'; end if;
 perform subscriptions.lock_resource_usage(p_pid);
 select * into r from subscriptions.public_media_publications where photographer_id=p_pid and publication_id=p_publication;
 if not found then raise exception 'PUBLICATION_NOT_FOUND'; end if;
 if r.state in ('retiring','deleted') then return r; end if;
 if r.state<>'live' or exists(select 1 from subscriptions.public_media_publications where photographer_id=p_pid and slot=r.slot and entity_id=r.entity_id and state in ('writing','abandoning')) then raise exception 'PUBLICATION_RECONCILIATION_REQUIRED'; end if;
 update subscriptions.storage_objects set state='pending_delete' where object_id=r.object_id and state='retained';
 if not found then raise exception 'PUBLICATION_RECONCILIATION_REQUIRED'; end if;
 update subscriptions.public_media_publications set state='retiring',updated_at=clock_timestamp() where publication_id=p_publication returning * into r;
 return r;
end $$;
revoke all on function subscriptions.withdraw_public_media_publication(uuid,uuid,boolean) from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime;

-- Owner-only offline reconciliation. Caller drains writers before begin and
-- verifies origin absence AND applicable cache invalidation before complete.
create function subscriptions.cleanup_public_media_publication(p_pid uuid,p_publication uuid,p_action text)
returns subscriptions.public_media_publications language plpgsql set search_path='' as $$
declare r subscriptions.public_media_publications%rowtype;
begin
 if p_action is null or p_action not in ('inspect','begin','complete') then raise exception 'INVALID_PUBLICATION_ACTION'; end if;
 perform subscriptions.lock_resource_usage(p_pid);
 select * into r from subscriptions.public_media_publications where photographer_id=p_pid and publication_id=p_publication;
 if not found then raise exception 'PUBLICATION_NOT_FOUND'; end if;
 if p_action='inspect' or r.state='deleted' then return r; end if;
 if r.state='live' then raise exception 'PUBLICATION_STILL_LIVE'; end if;
 if p_action='begin' then
  if r.state='writing' then update subscriptions.public_media_publications set state='abandoning',updated_at=clock_timestamp() where publication_id=p_publication returning * into r; end if;
  return r;
 end if;
 if r.state not in ('abandoning','retiring') then raise exception 'PUBLICATION_CLEANUP_UNVERIFIED'; end if;
 if r.object_id is not null then
  update subscriptions.storage_objects set state='deleted',deleted_at=clock_timestamp() where object_id=r.object_id and state='pending_delete';
  if not found then raise exception 'PUBLICATION_CLEANUP_UNVERIFIED'; end if;
 end if;
 update subscriptions.public_media_publications set state='deleted',updated_at=clock_timestamp() where publication_id=p_publication returning * into r;
 return r;
end $$;
revoke all on function subscriptions.cleanup_public_media_publication(uuid,uuid,text) from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime;

-- Prevent removing a source draft until all of its public derivatives and
-- unresolved writes have been reconciled. Existing draft removal holds lock.
create function subscriptions.guard_public_media_draft_removal()
returns trigger language plpgsql set search_path='' as $$
begin
 if old.state='draft' and new.state<>'draft' and exists(select 1 from subscriptions.public_media_publications where asset_id=old.asset_id and state<>'deleted') then raise exception 'DRAFT_PUBLICATION_EXISTS'; end if;
 return new;
end $$;
revoke all on function subscriptions.guard_public_media_draft_removal() from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime;
create trigger guard_public_media_draft_removal before update of state on subscriptions.public_media_assets for each row execute function subscriptions.guard_public_media_draft_removal();
