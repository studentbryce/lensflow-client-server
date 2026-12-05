-- V2.3.7f: bounded direct staging and durable website draft attachments.
-- Runtime executes one narrow dispatch; no direct grants to tables.
create table subscriptions.website_media_uploads (
 upload_id uuid primary key default gen_random_uuid(),
 photographer_id uuid not null references public.photographer_profiles(photographer_id) on delete restrict,
 slot text not null check(slot in ('hero','about')),
 operation_key uuid not null,
 staging_key text not null unique,
 byte_size bigint not null check(byte_size between 1 and 26214400),
 content_type text not null check(content_type in ('image/jpeg','image/png','image/webp')),
 state text not null default 'reserved' check(state in ('reserved','finalizing','cleanup','abandoning','completed','cancelled')),
 asset_id uuid references subscriptions.public_media_assets(asset_id),
 sign_until timestamptz not null,
 finalize_until timestamptz not null,
 cleanup_after timestamptz not null,
 unique(photographer_id,operation_key),
 check((state in ('cleanup','completed'))=(asset_id is not null))
);
create table subscriptions.website_media_attachments (
 photographer_id uuid not null references public.photographer_profiles(photographer_id) on delete restrict,
 slot text not null check(slot in ('hero','about')),
 entity_id uuid not null,
 asset_id uuid not null references subscriptions.public_media_assets(asset_id) on delete restrict,
 primary key(photographer_id,slot),
 unique(asset_id)
);
alter table subscriptions.website_media_uploads enable row level security;
alter table subscriptions.website_media_attachments enable row level security;
revoke all on subscriptions.website_media_uploads,subscriptions.website_media_attachments from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime;
create or replace function subscriptions.reserved_storage_bytes(p_photographer_id uuid)
returns bigint language sql stable set search_path='' as $$
 select (coalesce((select sum(case when state in ('reserved','finalizing') then byte_size*2+preview_bytes when state in ('committed_cleanup','cancelled_cleanup') then byte_size+preview_bytes else 0 end) from subscriptions.upload_reservations where photographer_id=p_photographer_id),0)
 +coalesce((select sum(byte_size) from subscriptions.gallery_preview_revisions where photographer_id=p_photographer_id and state='pending'),0)
 +coalesce((select sum(byte_size) from subscriptions.public_media_assets where photographer_id=p_photographer_id and state in ('allocated','writing','abandoning')),0)
 +coalesce((select sum(byte_size) from subscriptions.public_media_publications where photographer_id=p_photographer_id and state in ('writing','abandoning')),0)
 +coalesce((select sum(byte_size) from subscriptions.website_media_uploads where photographer_id=p_photographer_id and state in ('reserved','finalizing','cleanup','abandoning')),0))::bigint;
$$;
create function subscriptions.guard_website_draft_attachment()
returns trigger language plpgsql set search_path='' as $$
begin
 if old.state='draft' and new.state<>'draft' and exists(select 1 from subscriptions.website_media_attachments where asset_id=old.asset_id) then raise exception 'DRAFT_ATTACHED'; end if;
 return new;
end $$;
revoke all on function subscriptions.guard_website_draft_attachment() from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime;
create trigger guard_website_draft_attachment before update of state on subscriptions.public_media_assets for each row execute function subscriptions.guard_website_draft_attachment();

-- Owner-only core. Runtime caller is trusted Express after application-session
-- validation; re-resolve actual photographer and restrict actions to hero/about.
create function subscriptions.website_media_runtime(p_user uuid,p_action text,p_input jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare pid uuid; u subscriptions.website_media_uploads%rowtype; a subscriptions.public_media_assets%rowtype;
 r subscriptions.public_media_publications%rowtype; att subscriptions.website_media_attachments%rowtype;
 v_slot text:=p_input->>'slot'; v_id uuid; v_op uuid; v_size bigint; v_type text; v_ent uuid; v_asset uuid;
 v_current uuid; v_rows jsonb; v_etag text; v_now timestamptz:=clock_timestamp();
begin
 select pp.photographer_id into pid from public.photographer_profiles pp join public.profiles p on p.user_id=pp.user_id where pp.user_id=p_user and p.role='photographer';
 if pid is null then raise exception 'PHOTOGRAPHER_REQUIRED'; end if;
 perform subscriptions.lock_resource_usage(pid);
 if p_action='status' then
  return jsonb_build_object('eligible',exists(select 1 from subscriptions.storage_inventory_state where photographer_id=pid) and not exists(select 1 from subscriptions.gallery_storage_pilots where photographer_id=pid and enabled),
  'photographer_id',pid,'attachments',coalesce((select jsonb_agg(jsonb_build_object('slot',t.slot,'asset_id',t.asset_id,'entity_id',t.entity_id,'draft_key',d.draft_key,'byte_size',d.byte_size,'publication_id',(select publication_id from subscriptions.public_media_publications q where q.photographer_id=pid and q.slot=t.slot and q.entity_id=t.entity_id and q.state='live'),'published_asset_id',(select asset_id from subscriptions.public_media_publications q where q.photographer_id=pid and q.slot=t.slot and q.entity_id=t.entity_id and q.state='live'))) from subscriptions.website_media_attachments t join subscriptions.public_media_assets d on d.asset_id=t.asset_id and d.photographer_id=pid and d.state='draft' where t.photographer_id=pid),'[]'::jsonb));
 end if;
 if not exists(select 1 from subscriptions.storage_inventory_state where photographer_id=pid) or exists(select 1 from subscriptions.gallery_storage_pilots where photographer_id=pid and enabled) then raise exception 'STORAGE_INVENTORY_UNVERIFIED'; end if;
 if p_action='reserve' then
  v_op:=(p_input->>'operationKey')::uuid; v_size:=(p_input->>'size')::bigint; v_type:=p_input->>'type';
  if v_slot is null or v_slot not in ('hero','about') or v_op is null or v_size is null or v_size not between 1 and 26214400 or v_type is null or v_type not in ('image/jpeg','image/png','image/webp') then raise exception 'INVALID_PUBLIC_MEDIA'; end if;
  select * into u from subscriptions.website_media_uploads where photographer_id=pid and operation_key=v_op;
  if found then
   if u.slot<>v_slot or u.byte_size<>v_size or u.content_type<>v_type then raise exception 'RESERVATION_OPERATION_CONFLICT'; end if;
   return to_jsonb(u);
  end if;
  if subscriptions.registered_storage_bytes(pid)::numeric+subscriptions.reserved_storage_bytes(pid)::numeric+v_size>subscriptions.quota_limit(pid,'storage_bytes') then raise exception 'SUBSCRIPTION_QUOTA_EXCEEDED'; end if;
  v_id:=gen_random_uuid();
  insert into subscriptions.website_media_uploads(upload_id,photographer_id,slot,operation_key,staging_key,byte_size,content_type,sign_until,finalize_until,cleanup_after)
  values(v_id,pid,v_slot,v_op,pid::text||'/staging/website/'||v_id::text,v_size,v_type,v_now+interval '15 minutes',v_now+interval '60 minutes',v_now+interval '75 minutes') returning * into u;
  return to_jsonb(u);
 end if;
 if p_action in ('get_upload','claim_upload','allocate_draft','claim_draft','commit_draft','finish_upload') then
  select * into u from subscriptions.website_media_uploads where photographer_id=pid and upload_id=(p_input->>'uploadId')::uuid;
  if not found then raise exception 'RESERVATION_NOT_FOUND'; end if;
  if p_action='get_upload' then return to_jsonb(u); end if;
  if p_action='claim_upload' then
   if u.state<>'reserved' or v_now>=u.finalize_until then raise exception 'RESERVATION_NOT_FINALIZABLE'; end if;
   update subscriptions.website_media_uploads set state='finalizing' where upload_id=u.upload_id returning * into u; return to_jsonb(u);
  end if;
  if u.state<>'finalizing' then raise exception 'RESERVATION_NOT_FINALIZABLE'; end if;
  if p_action='allocate_draft' then
   a:=subscriptions.allocate_public_media_draft(pid,u.slot,u.operation_key,(p_input->>'size')::bigint,p_input->>'sha256'); return to_jsonb(a);
  end if;
  select * into a from subscriptions.public_media_assets where photographer_id=pid and operation_key=u.operation_key and slot=u.slot and asset_id=(p_input->>'assetId')::uuid;
  if not found then raise exception 'DRAFT_NOT_FOUND'; end if;
  if p_action='claim_draft' then a:=subscriptions.claim_public_media_draft(pid,a.asset_id); return to_jsonb(a); end if;
  if p_action='commit_draft' then a:=subscriptions.commit_public_media_draft(pid,a.asset_id,(p_input->>'size')::bigint,p_input->>'sha256',p_input->>'etag'); return to_jsonb(a); end if;
  if a.state<>'draft' then raise exception 'DRAFT_NOT_FOUND'; end if;
  update subscriptions.website_media_uploads set state='cleanup',asset_id=a.asset_id where upload_id=u.upload_id returning * into u; return to_jsonb(u);
 end if;
 if v_slot is null or v_slot not in ('hero','about') then raise exception 'INVALID_PUBLIC_MEDIA'; end if;
 if p_action='get_draft' then
  select * into a from subscriptions.public_media_assets where photographer_id=pid and asset_id=(p_input->>'assetId')::uuid and slot=v_slot and state='draft';
  if not found then raise exception 'DRAFT_NOT_FOUND'; end if;
  return to_jsonb(a);
 end if;
 if v_slot='hero' then select website_id into v_ent from public.website_settings where photographer_id=pid;
 else select content_id into v_ent from public.website_content where photographer_id=pid and section='about' order by display_order,created_at,content_id limit 1; end if;
 if v_ent is null then raise exception 'PUBLICATION_TARGET_NOT_VISIBLE'; end if;
 if p_action='attach' then
  v_asset:=(p_input->>'assetId')::uuid;
  if v_asset is not null and not exists(select 1 from subscriptions.public_media_assets where photographer_id=pid and asset_id=v_asset and slot=v_slot and state='draft') then raise exception 'DRAFT_NOT_FOUND'; end if;
  if exists(select 1 from subscriptions.public_media_publications where photographer_id=pid and slot=v_slot and state in ('writing','abandoning')) then raise exception 'PUBLICATION_RECONCILIATION_REQUIRED'; end if;
  if v_asset is null then
   for r in select * from subscriptions.public_media_publications where photographer_id=pid and slot=v_slot and state='live' loop
    perform subscriptions.withdraw_public_media_publication(pid,r.publication_id,true);
   end loop;
   delete from subscriptions.website_media_attachments where photographer_id=pid and slot=v_slot;
  else
   insert into subscriptions.website_media_attachments(photographer_id,slot,entity_id,asset_id) values(pid,v_slot,v_ent,v_asset)
   on conflict(photographer_id,slot) do update set entity_id=excluded.entity_id,asset_id=excluded.asset_id;
  end if;
  return jsonb_build_object('asset_id',v_asset,'entity_id',v_ent);
 end if;
 select * into att from subscriptions.website_media_attachments where photographer_id=pid and slot=v_slot and entity_id=v_ent;
 if p_action='withdraw' then
  select publication_id into v_current from subscriptions.public_media_publications where photographer_id=pid and slot=v_slot and entity_id=v_ent and state='live';
  if v_current is null then return jsonb_build_object('state','none'); end if;
  if p_input->>'confirm' is distinct from 'true' then raise exception 'PUBLICATION_CONFIRMATION_REQUIRED'; end if;
  r:=subscriptions.withdraw_public_media_publication(pid,v_current,true); return to_jsonb(r);
 end if;
 if p_action='begin_publication' then
  if att.asset_id is null or att.asset_id is distinct from (p_input->>'assetId')::uuid then raise exception 'DRAFT_NOT_FOUND'; end if;
  return subscriptions.begin_public_media_publication(pid,att.asset_id,v_ent,(p_input->>'operationKey')::uuid,(p_input->>'expectedPublicationId')::uuid,(p_input->>'confirm')::boolean);
 end if;
 if p_action='commit_publication' then
  select * into r from subscriptions.public_media_publications where photographer_id=pid and publication_id=(p_input->>'publicationId')::uuid and slot=v_slot and entity_id=v_ent and asset_id=att.asset_id;
  if not found then raise exception 'PUBLICATION_NOT_FOUND'; end if;
  r:=subscriptions.commit_public_media_publication(pid,r.publication_id,(p_input->>'size')::bigint,p_input->>'sha256',p_input->>'etag'); return to_jsonb(r);
 end if;
 raise exception 'INVALID_PUBLIC_MEDIA';
end $$;
revoke all on function subscriptions.website_media_runtime(uuid,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function subscriptions.website_media_runtime(uuid,text,jsonb) to lensflow_v2_gallery_runtime;

-- Offline reconciliation for staging only, with expiry and explicit drain
-- supplied by the trusted operator; no browser route. Never deletes draft.
create function subscriptions.website_media_stage_cleanup(p_upload uuid,p_action text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare u subscriptions.website_media_uploads%rowtype; pid uuid;
begin
 select photographer_id into pid from subscriptions.website_media_uploads where upload_id=p_upload;
 if pid is null then raise exception 'RESERVATION_NOT_FOUND'; end if;
 perform subscriptions.lock_resource_usage(pid);
 select * into u from subscriptions.website_media_uploads where upload_id=p_upload;
 if p_action is null or p_action not in ('inspect','begin','complete') then raise exception 'INVALID_PUBLIC_MEDIA'; end if;
 if p_action='inspect' or u.state in ('completed','cancelled') then return to_jsonb(u)||jsonb_build_object('eligible',clock_timestamp()>=u.cleanup_after); end if;
 if clock_timestamp()<u.cleanup_after then raise exception 'RESERVATION_EXPIRED'; end if;
 if p_action='begin' then
  if u.state in ('reserved','finalizing') then update subscriptions.website_media_uploads set state='abandoning' where upload_id=p_upload returning * into u; end if;
 else
  if u.state not in ('abandoning','cleanup') then raise exception 'RESERVATION_NOT_FINALIZABLE'; end if;
  update subscriptions.website_media_uploads set state=case when asset_id is null then 'cancelled' else 'completed' end where upload_id=p_upload returning * into u;
 end if;
 return to_jsonb(u)||jsonb_build_object('eligible',true);
end $$;
revoke all on function subscriptions.website_media_stage_cleanup(uuid,text) from public,anon,authenticated,service_role;
grant execute on function subscriptions.website_media_stage_cleanup(uuid,text) to lensflow_v2_gallery_runtime;
