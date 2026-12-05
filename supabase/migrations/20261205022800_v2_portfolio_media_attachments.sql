-- V2.3.7g: reuse private staging for portfolio, with no website-slot attachment.
alter table subscriptions.website_media_uploads drop constraint website_media_uploads_slot_check;
alter table subscriptions.website_media_uploads add constraint website_media_uploads_slot_check check(slot in ('hero','about','portfolio'));
alter table subscriptions.public_media_assets add column source_media_id uuid;
alter table subscriptions.public_media_assets add constraint public_media_source_slot_check check(source_media_id is null or slot='portfolio');
alter table public.portfolio_items alter column media_url drop not null;
alter table public.portfolio_items add column storage_provider text not null default 'supabase' check(storage_provider in ('supabase','r2'));
alter table public.portfolio_items add constraint portfolio_provider_urls_check check((storage_provider='supabase' and media_url is not null) or (storage_provider='r2' and media_url is null and thumbnail_url is null));

create table subscriptions.portfolio_media_attachments(
 portfolio_id uuid primary key references public.portfolio_items(portfolio_id) on delete restrict,
 photographer_id uuid not null references public.photographer_profiles(photographer_id) on delete restrict,
 asset_id uuid not null unique references subscriptions.public_media_assets(asset_id) on delete restrict
);
alter table subscriptions.portfolio_media_attachments enable row level security;
revoke all on subscriptions.portfolio_media_attachments from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime;
create function subscriptions.guard_portfolio_draft_removal() returns trigger language plpgsql set search_path='' as $$
begin
 if old.state='draft' and new.state<>'draft' and exists(select 1 from subscriptions.portfolio_media_attachments where asset_id=old.asset_id) then raise exception 'DRAFT_ATTACHED'; end if;
 return new;
end $$;
revoke all on function subscriptions.guard_portfolio_draft_removal() from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime;
create trigger guard_portfolio_draft_removal before update of state on subscriptions.public_media_assets for each row execute function subscriptions.guard_portfolio_draft_removal();
-- Preserve legacy reordering and FK source cleanup; R2 lifecycle changes go
-- through the trusted owner runtime, not the old URL-based mutation API.
create function subscriptions.guard_r2_portfolio_item() returns trigger language plpgsql set search_path='' as $$
begin
 if current_user='postgres' then if tg_op='DELETE' then return old; else return new; end if; end if;
 if tg_op='INSERT' then if new.storage_provider='r2' then raise exception 'R2_PORTFOLIO_RUNTIME_REQUIRED'; end if; return new; end if;
 if tg_op='DELETE' then if old.storage_provider='r2' then raise exception 'R2_PORTFOLIO_RUNTIME_REQUIRED'; end if; return old; end if;
 if old.storage_provider<>new.storage_provider then raise exception 'R2_PORTFOLIO_RUNTIME_REQUIRED'; end if;
 if old.storage_provider='r2' and ((to_jsonb(old)-array['display_order','updated_at','source_media_id']) is distinct from (to_jsonb(new)-array['display_order','updated_at','source_media_id']) or (new.source_media_id is distinct from old.source_media_id and new.source_media_id is not null)) then raise exception 'R2_PORTFOLIO_RUNTIME_REQUIRED'; end if;
 return new;
end $$;
revoke all on function subscriptions.guard_r2_portfolio_item() from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime;
create trigger guard_r2_portfolio_item before insert or update or delete on public.portfolio_items for each row execute function subscriptions.guard_r2_portfolio_item();

create or replace function subscriptions.website_media_runtime(p_user uuid,p_action text,p_input jsonb)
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
  if v_slot is null or v_slot not in ('hero','about','portfolio') or v_op is null or v_size is null or v_size not between 1 and 26214400 or v_type is null or v_type not in ('image/jpeg','image/png','image/webp') then raise exception 'INVALID_PUBLIC_MEDIA'; end if;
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
 if v_slot is null or v_slot not in ('hero','about','portfolio') then raise exception 'INVALID_PUBLIC_MEDIA'; end if;
 if p_action='get_draft' then
  select * into a from subscriptions.public_media_assets where photographer_id=pid and asset_id=(p_input->>'assetId')::uuid and slot=v_slot and state='draft';
  if not found then raise exception 'DRAFT_NOT_FOUND'; end if;
  return to_jsonb(a);
 end if;
 if v_slot='portfolio' then raise exception 'INVALID_PUBLIC_MEDIA'; end if;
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


-- Narrow owner runtime; user identity supplied only by verified Express session.
create function subscriptions.portfolio_media_runtime(p_user uuid,p_action text,p_input jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare pid uuid; a subscriptions.public_media_assets%rowtype; i public.portfolio_items%rowtype; m public.media%rowtype; r subscriptions.public_media_publications%rowtype; t subscriptions.portfolio_media_attachments%rowtype; v_asset uuid; v_source uuid; v_op uuid; v_etag text; v_pub boolean; v_id uuid;
begin
 select pp.photographer_id into pid from public.photographer_profiles pp join public.profiles p on p.user_id=pp.user_id where pp.user_id=p_user and p.role='photographer';
 if pid is null then raise exception 'PHOTOGRAPHER_REQUIRED'; end if;
 perform subscriptions.lock_resource_usage(pid);
 if not exists(select 1 from subscriptions.storage_inventory_state where photographer_id=pid) or exists(select 1 from subscriptions.gallery_storage_pilots where photographer_id=pid and enabled) then raise exception 'STORAGE_INVENTORY_UNVERIFIED'; end if;
 if p_action='list' then
  return coalesce((select jsonb_agg(jsonb_build_object('portfolio_id',t.portfolio_id,'asset_id',a.asset_id,'draft_key',a.draft_key,'publication_id',(select publication_id from subscriptions.public_media_publications q where q.photographer_id=pid and q.slot='portfolio' and q.entity_id=t.portfolio_id and q.state='live'),'visible',subscriptions.public_media_target_visible(pid,'portfolio',t.portfolio_id))) from subscriptions.portfolio_media_attachments t join subscriptions.public_media_assets a on a.asset_id=t.asset_id and a.photographer_id=pid and a.state='draft' where t.photographer_id=pid),'[]'::jsonb);
 end if;
 if p_action in ('source','import_allocate','import_claim','import_commit') then
  if (p_input->>'confirm')::boolean is distinct from true then raise exception 'PUBLICATION_CONFIRMATION_REQUIRED'; end if;
  v_source:=(p_input->>'sourceMediaId')::uuid;
  select * into m from public.media where media_id=v_source and photographer_id=pid and media_type='image' and exists(select 1 from public.galleries g where g.gallery_id=media.gallery_id and g.photographer_id=pid);
  if not found or m.file_size is null or m.file_size not between 1 and 26214400 or m.mime_type not in ('image/jpeg','image/png','image/webp') then raise exception 'INVALID_SOURCE'; end if;
  if m.storage_provider='r2' then
   select provider_etag into v_etag from subscriptions.storage_objects where photographer_id=pid and provider='r2' and bucket_name='lensflow-v2-private-media' and purpose='original' and entity_id=m.gallery_id and object_key=m.storage_path and byte_size=m.file_size and content_type=m.mime_type and state='retained';
   if v_etag is null then raise exception 'INVALID_SOURCE'; end if;
  end if;
  if p_action='source' then return jsonb_build_object('media_id',m.media_id,'gallery_id',m.gallery_id,'photographer_id',pid,'storage_provider',m.storage_provider,'storage_path',m.storage_path,'file_size',m.file_size,'mime_type',m.mime_type,'etag',v_etag); end if;
  v_op:=(p_input->>'operationKey')::uuid;
  if p_action='import_allocate' then
   select * into a from subscriptions.public_media_assets where photographer_id=pid and operation_key=v_op;
   if found and (a.slot<>'portfolio' or a.source_media_id is distinct from v_source) then raise exception 'RESERVATION_OPERATION_CONFLICT'; end if;
   a:=subscriptions.allocate_public_media_draft(pid,'portfolio',v_op,(p_input->>'size')::bigint,p_input->>'sha256');
   update subscriptions.public_media_assets set source_media_id=v_source where asset_id=a.asset_id returning * into a;
   return to_jsonb(a);
  end if;
  select * into a from subscriptions.public_media_assets where photographer_id=pid and operation_key=v_op and asset_id=(p_input->>'assetId')::uuid and slot='portfolio' and source_media_id=v_source;
  if not found then raise exception 'DRAFT_NOT_FOUND'; end if;
  if p_action='import_claim' then a:=subscriptions.claim_public_media_draft(pid,a.asset_id);
  else a:=subscriptions.commit_public_media_draft(pid,a.asset_id,(p_input->>'size')::bigint,p_input->>'sha256',p_input->>'etag'); end if;
  return to_jsonb(a);
 end if;
 if p_action='create' then
  v_asset:=(p_input->>'assetId')::uuid; v_pub:=(p_input->>'published')::boolean;
  if v_pub is null or nullif(btrim(p_input->>'title'),'') is null then raise exception 'INVALID_PORTFOLIO'; end if;
  select * into a from subscriptions.public_media_assets where photographer_id=pid and asset_id=v_asset and slot='portfolio' and state='draft';
  if not found then raise exception 'DRAFT_NOT_FOUND'; end if;
  select * into t from subscriptions.portfolio_media_attachments where asset_id=v_asset and photographer_id=pid;
  if found then select * into i from public.portfolio_items where portfolio_id=t.portfolio_id; return to_jsonb(i); end if;
  if a.source_media_id is not null and not exists(select 1 from public.media where media_id=a.source_media_id and photographer_id=pid) then raise exception 'INVALID_SOURCE'; end if;
  insert into public.portfolio_items(photographer_id,title,description,category,published,media_url,thumbnail_url,storage_provider,source_media_id,display_order)
  values(pid,p_input->>'title',p_input->>'description',p_input->>'category',v_pub,null,null,'r2',a.source_media_id,(select coalesce(max(display_order),-1)+1 from public.portfolio_items where photographer_id=pid)) returning * into i;
  insert into subscriptions.portfolio_media_attachments(portfolio_id,photographer_id,asset_id) values(i.portfolio_id,pid,a.asset_id);
  return to_jsonb(i);
 end if;
 v_id:=(p_input->>'portfolioId')::uuid;
 select * into i from public.portfolio_items where portfolio_id=v_id and photographer_id=pid and storage_provider='r2';
 if not found then raise exception 'PORTFOLIO_NOT_FOUND'; end if;
 select * into t from subscriptions.portfolio_media_attachments where portfolio_id=v_id and photographer_id=pid;
 if not found then raise exception 'DRAFT_NOT_FOUND'; end if;
 if p_action='update' or p_action='delete' then
  if exists(select 1 from subscriptions.public_media_publications where photographer_id=pid and slot='portfolio' and entity_id=v_id and state in ('writing','abandoning')) then raise exception 'PUBLICATION_RECONCILIATION_REQUIRED'; end if;
  v_pub:=case when p_action='delete' then false else (p_input->>'published')::boolean end;
  if v_pub is null then raise exception 'INVALID_PORTFOLIO'; end if;
  if not v_pub then
   for r in select * from subscriptions.public_media_publications where photographer_id=pid and slot='portfolio' and entity_id=v_id and state='live' loop perform subscriptions.withdraw_public_media_publication(pid,r.publication_id,true); end loop;
  end if;
  if p_action='delete' then
   delete from subscriptions.portfolio_media_attachments where portfolio_id=v_id;
   delete from public.portfolio_items where portfolio_id=v_id;
   return jsonb_build_object('deleted',true,'portfolio_id',v_id);
  end if;
  update public.portfolio_items set published=v_pub where portfolio_id=v_id returning * into i;
  return to_jsonb(i);
 end if;
 if p_action='begin_publication' then
  if t.asset_id is distinct from (p_input->>'assetId')::uuid then raise exception 'DRAFT_NOT_FOUND'; end if;
  return subscriptions.begin_public_media_publication(pid,t.asset_id,v_id,(p_input->>'operationKey')::uuid,(p_input->>'expectedPublicationId')::uuid,(p_input->>'confirm')::boolean);
 end if;
 if p_action='commit_publication' then
  select * into r from subscriptions.public_media_publications where photographer_id=pid and publication_id=(p_input->>'publicationId')::uuid and slot='portfolio' and entity_id=v_id and asset_id=t.asset_id;
  if not found then raise exception 'PUBLICATION_NOT_FOUND'; end if;
  r:=subscriptions.commit_public_media_publication(pid,r.publication_id,(p_input->>'size')::bigint,p_input->>'sha256',p_input->>'etag'); return to_jsonb(r);
 end if;
 raise exception 'INVALID_PORTFOLIO';
end $$;
revoke all on function subscriptions.portfolio_media_runtime(uuid,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function subscriptions.portfolio_media_runtime(uuid,text,jsonb) to lensflow_v2_gallery_runtime;
