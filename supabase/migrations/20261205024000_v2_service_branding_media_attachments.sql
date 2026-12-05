-- V2.3.7h: share staged intake with service and business branding images.
alter table subscriptions.website_media_uploads drop constraint website_media_uploads_slot_check;
alter table subscriptions.website_media_uploads add constraint website_media_uploads_slot_check check(slot in ('hero','about','portfolio','service','logo','profile'));

create table subscriptions.business_media_attachments(
 photographer_id uuid not null references public.photographer_profiles(photographer_id) on delete restrict,
 slot text not null check(slot in ('service','logo','profile')),
 entity_id uuid not null,
 asset_id uuid not null unique references subscriptions.public_media_assets(asset_id) on delete restrict,
 approved boolean not null default false,
 primary key(photographer_id,slot,entity_id),
 check(slot='service' or entity_id=photographer_id)
);
alter table subscriptions.business_media_attachments enable row level security;
revoke all on subscriptions.business_media_attachments from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime;
create function subscriptions.guard_business_draft_removal() returns trigger language plpgsql set search_path='' as $$
begin
 if old.state='draft' and new.state<>'draft' and exists(select 1 from subscriptions.business_media_attachments where asset_id=old.asset_id) then raise exception 'DRAFT_ATTACHED'; end if;
 return new;
end $$;
revoke all on function subscriptions.guard_business_draft_removal() from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime;
create trigger guard_business_draft_removal before update of state on subscriptions.public_media_assets for each row execute function subscriptions.guard_business_draft_removal();

-- Active service catalogue is a separate audience. Only explicitly approved
-- attachments can become live; anonymous lookup retains website visibility.
create function subscriptions.public_media_publication_eligible(p_pid uuid,p_slot text,p_entity uuid)
returns boolean language sql stable set search_path='' as $$
 select case when p_slot='service' then exists(
 select 1 from subscriptions.business_media_attachments t join public.services s on s.service_id=t.entity_id and s.photographer_id=t.photographer_id
 where t.photographer_id=p_pid and t.slot='service' and t.entity_id=p_entity and t.approved and s.is_active)
 when p_slot in ('logo','profile') then subscriptions.public_media_target_visible(p_pid,p_slot,p_entity) and exists(
 select 1 from subscriptions.business_media_attachments t where t.photographer_id=p_pid and t.slot=p_slot and t.entity_id=p_entity and t.approved)
 else subscriptions.public_media_target_visible(p_pid,p_slot,p_entity) end;
$$;
revoke all on function subscriptions.public_media_publication_eligible(uuid,text,uuid) from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime;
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
  if v_slot is null or v_slot not in ('hero','about','portfolio','service','logo','profile') or v_op is null or v_size is null or v_size not between 1 and 26214400 or v_type is null or v_type not in ('image/jpeg','image/png','image/webp') then raise exception 'INVALID_PUBLIC_MEDIA'; end if;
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
 if v_slot is null or v_slot not in ('hero','about','portfolio','service','logo','profile') then raise exception 'INVALID_PUBLIC_MEDIA'; end if;
 if p_action='get_draft' then
  select * into a from subscriptions.public_media_assets where photographer_id=pid and asset_id=(p_input->>'assetId')::uuid and slot=v_slot and state='draft';
  if not found then raise exception 'DRAFT_NOT_FOUND'; end if;
  return to_jsonb(a);
 end if;
 if v_slot in ('portfolio','service','logo','profile') then raise exception 'INVALID_PUBLIC_MEDIA'; end if;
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



create or replace function subscriptions.begin_public_media_publication(p_pid uuid,p_asset uuid,p_entity uuid,p_operation uuid,p_expected uuid,p_confirm boolean)
returns jsonb language plpgsql set search_path='' as $$
declare a subscriptions.public_media_assets%rowtype; r subscriptions.public_media_publications%rowtype; v_id uuid:=gen_random_uuid(); v_current uuid; v_etag text;
begin
 if p_confirm is distinct from true or p_pid is null or p_asset is null or p_entity is null or p_operation is null then raise exception 'PUBLICATION_CONFIRMATION_REQUIRED'; end if;
 perform subscriptions.lock_resource_usage(p_pid);
 if not exists(select 1 from subscriptions.storage_inventory_state where photographer_id=p_pid)
 or exists(select 1 from subscriptions.gallery_storage_pilots where photographer_id=p_pid and enabled) then raise exception 'STORAGE_INVENTORY_UNVERIFIED'; end if;
 select * into a from subscriptions.public_media_assets where asset_id=p_asset and photographer_id=p_pid and state='draft';
 if not found then raise exception 'DRAFT_NOT_FOUND'; end if;
 if not subscriptions.public_media_publication_eligible(p_pid,a.slot,p_entity) then raise exception 'PUBLICATION_TARGET_NOT_VISIBLE'; end if;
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

create or replace function subscriptions.commit_public_media_publication(p_pid uuid,p_publication uuid,p_size bigint,p_sha text,p_etag text)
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
 if not subscriptions.public_media_publication_eligible(p_pid,r.slot,r.entity_id) then raise exception 'PUBLICATION_TARGET_NOT_VISIBLE'; end if;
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


-- Save website text, exact private attachments, and visibility in one transaction.
-- Publication object creation follows separately; old current derivative stays
-- live until replacement commit. Legacy URLs are never populated with signed URLs.
create or replace function subscriptions.save_website_media_runtime(p_user uuid,p_body jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare pid uuid; prof public.photographer_profiles%rowtype; w public.website_settings%rowtype; c public.website_content%rowtype;
 v_settings jsonb:=p_body->'settings'; v_about jsonb:=p_body->'about'; v_slot text; v_asset uuid; v_pub boolean:=(p_body->>'published')::boolean; v_about_id uuid:=(p_body->>'about_id')::uuid; r subscriptions.public_media_publications%rowtype;
begin
 select pp.photographer_id into pid from public.photographer_profiles pp join public.profiles p on p.user_id=pp.user_id where pp.user_id=p_user and p.role='photographer';
 if pid is null then raise exception 'PHOTOGRAPHER_REQUIRED'; end if;
 perform subscriptions.lock_resource_usage(pid);
 if not exists(select 1 from subscriptions.storage_inventory_state where photographer_id=pid) or exists(select 1 from subscriptions.gallery_storage_pilots where photographer_id=pid and enabled) then raise exception 'STORAGE_INVENTORY_UNVERIFIED'; end if;
 if jsonb_typeof(p_body->'media_assets') is distinct from 'object' or not ((p_body->'media_assets') ?& array['hero','about']) then raise exception 'INVALID_PUBLIC_MEDIA'; end if;
 if exists(select 1 from subscriptions.public_media_publications where photographer_id=pid and slot in ('hero','about') and state in ('writing','abandoning')) then raise exception 'PUBLICATION_RECONCILIATION_REQUIRED'; end if;
 -- Existing URL fields stay unchanged if an R2 replacement is selected.
 -- Clear them only on explicit removal; no client-provided URLs accepted.
 insert into public.website_settings(photographer_id,primary_colour,secondary_colour,heading_font,body_font,navigation_font,hero_title,hero_description,show_about,show_services,show_portfolio,show_reviews,show_contact)
 values(pid,v_settings->>'primary_colour',v_settings->>'secondary_colour',v_settings->>'heading_font',v_settings->>'body_font',v_settings->>'navigation_font',v_settings->>'hero_title',v_settings->>'hero_description',(v_settings->>'show_about')::boolean,(v_settings->>'show_services')::boolean,(v_settings->>'show_portfolio')::boolean,(v_settings->>'show_reviews')::boolean,(v_settings->>'show_contact')::boolean)
 on conflict(photographer_id) do update set primary_colour=excluded.primary_colour,secondary_colour=excluded.secondary_colour,heading_font=excluded.heading_font,body_font=excluded.body_font,navigation_font=excluded.navigation_font,hero_title=excluded.hero_title,hero_description=excluded.hero_description,show_about=excluded.show_about,show_services=excluded.show_services,show_portfolio=excluded.show_portfolio,show_reviews=excluded.show_reviews,show_contact=excluded.show_contact
 returning * into w;
 select * into c from public.website_content where photographer_id=pid and section='about' order by display_order,created_at,content_id limit 1;
 if v_about_id is distinct from c.content_id then raise exception 'ABOUT_NOT_FOUND'; end if;
 if c.content_id is null then
  insert into public.website_content(photographer_id,section,title,content,published) values(pid,'about',v_about->>'title',v_about->>'content',true) returning * into c;
 else
  update public.website_content set title=v_about->>'title',content=v_about->>'content',published=true where content_id=c.content_id returning * into c;
 end if;
 if exists(select 1 from jsonb_array_elements_text(p_body->'featured') f(id) where not exists(select 1 from public.reviews where review_id=f.id::uuid and photographer_id=pid and status='approved')) then raise exception 'INVALID_REVIEWS'; end if;
 delete from public.website_featured_reviews where photographer_id=pid;
 insert into public.website_featured_reviews(photographer_id,review_id,display_order) select pid,x.id::uuid,x.ord::smallint from jsonb_array_elements_text(p_body->'featured') with ordinality x(id,ord);
 update public.photographer_profiles set slug=p_body->>'slug',published=v_pub where photographer_id=pid and user_id=p_user returning * into prof;
 foreach v_slot in array array['hero','about'] loop
  -- absent selection is represented by 'keep' for untouched legacy media.
  if p_body->'media_assets'->>v_slot is distinct from 'keep' then
   v_asset:=(p_body->'media_assets'->>v_slot)::uuid;
   perform subscriptions.website_media_runtime(p_user,'attach',jsonb_build_object('slot',v_slot,'assetId',v_asset));
   if v_asset is null then
    if v_slot='hero' then update public.website_settings set hero_image_url=null where website_id=w.website_id;
    else update public.website_content set image_url=null where content_id=c.content_id; end if;
   end if;
  end if;
 end loop;
 -- Withdraw all now-hidden website publications, including portfolio/service
 -- derivatives when the profile or corresponding section becomes hidden.
 for r in select * from subscriptions.public_media_publications where photographer_id=pid and state='live' and not subscriptions.public_media_publication_eligible(pid,slot,entity_id) loop
  perform subscriptions.withdraw_public_media_publication(pid,r.publication_id,true);
 end loop;
 return jsonb_build_object('profile',jsonb_build_object('photographer_id',prof.photographer_id,'business_name',prof.business_name,'slug',prof.slug,'published',prof.published),'about_id',c.content_id);
end $$;
revoke all on function subscriptions.save_website_media_runtime(uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function subscriptions.save_website_media_runtime(uuid,jsonb) to lensflow_v2_gallery_runtime;


-- Trusted runtime only. All changes to attached service records use the same
-- tenant lock; legacy services continue to work through existing RLS.
create function subscriptions.guard_attached_service() returns trigger language plpgsql security definer set search_path='' as $$
begin
 -- session_user is the dedicated trusted role only for internal runtime;
 -- ordinary PostgREST calls have session_user authenticator.
 if session_user in ('postgres','lensflow_v2_gallery_runtime') then
  if tg_op='DELETE' then return old; else return new; end if;
 end if;
 if exists(select 1 from subscriptions.business_media_attachments where photographer_id=old.photographer_id and slot='service' and entity_id=old.service_id) then raise exception 'R2_SERVICE_RUNTIME_REQUIRED'; end if;
 if tg_op='DELETE' then return old; else return new; end if;
end $$;
revoke all on function subscriptions.guard_attached_service() from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime;
create trigger guard_attached_service before update or delete on public.services for each row execute function subscriptions.guard_attached_service();

create function subscriptions.business_media_runtime(p_user uuid,p_action text,p_input jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare pid uuid; v_slot text:=p_input->>'slot'; v_entity uuid; v_asset uuid; v_approve boolean; v_change jsonb:=p_input->'changes'; a subscriptions.public_media_assets%rowtype; t subscriptions.business_media_attachments%rowtype; r subscriptions.public_media_publications%rowtype; s public.services%rowtype;
begin
 select pp.photographer_id into pid from public.photographer_profiles pp join public.profiles p on p.user_id=pp.user_id where pp.user_id=p_user and p.role='photographer';
 if pid is null then raise exception 'PHOTOGRAPHER_REQUIRED'; end if;
 perform subscriptions.lock_resource_usage(pid);
 if not exists(select 1 from subscriptions.storage_inventory_state where photographer_id=pid) or exists(select 1 from subscriptions.gallery_storage_pilots where photographer_id=pid and enabled) then raise exception 'STORAGE_INVENTORY_UNVERIFIED'; end if;
 if p_action='list' then
  return coalesce((select jsonb_agg(jsonb_build_object('slot',b.slot,'entity_id',b.entity_id,'asset_id',d.asset_id,'draft_key',d.draft_key,'approved',b.approved,'eligible',subscriptions.public_media_publication_eligible(pid,b.slot,b.entity_id),'publication_id',(select publication_id from subscriptions.public_media_publications q where q.photographer_id=pid and q.slot=b.slot and q.entity_id=b.entity_id and q.state='live'),'published_asset_id',(select asset_id from subscriptions.public_media_publications q where q.photographer_id=pid and q.slot=b.slot and q.entity_id=b.entity_id and q.state='live'))) from subscriptions.business_media_attachments b join subscriptions.public_media_assets d on d.asset_id=b.asset_id and d.photographer_id=pid and d.state='draft' where b.photographer_id=pid),'[]'::jsonb);
 end if;
 if v_slot is null or v_slot not in ('service','logo','profile') then raise exception 'INVALID_PUBLIC_MEDIA'; end if;
 v_entity:=case when v_slot='service' then (p_input->>'entityId')::uuid else pid end;
 v_asset:=(p_input->>'assetId')::uuid;
 v_approve:=(p_input->>'confirm')::boolean;
 if p_action='save_service' then
  if v_slot<>'service' or jsonb_typeof(v_change) is distinct from 'object' then raise exception 'INVALID_PUBLIC_MEDIA'; end if;
  if v_asset is not null and not exists(select 1 from subscriptions.public_media_assets where photographer_id=pid and asset_id=v_asset and slot='service' and state='draft') then raise exception 'DRAFT_NOT_FOUND'; end if;
  if v_entity is null then
   -- Asset attachment is a retry identity for image-bearing creation.
   if v_asset is not null then
    select * into t from subscriptions.business_media_attachments where photographer_id=pid and slot='service' and asset_id=v_asset;
    if found then select * into s from public.services where service_id=t.entity_id; return to_jsonb(s); end if;
   end if;
   insert into public.services(photographer_id,name,description,price,duration_minutes,deposit_amount,is_active)
   values(pid,v_change->>'name',v_change->>'description',(v_change->>'price')::numeric,(v_change->>'duration_minutes')::integer,(v_change->>'deposit_amount')::numeric,(v_change->>'is_active')::boolean) returning * into s;
   v_entity:=s.service_id;
  else
   select * into s from public.services where photographer_id=pid and service_id=v_entity;
   if not found then raise exception 'SERVICE_NOT_FOUND'; end if;
   if exists(select 1 from subscriptions.public_media_publications where photographer_id=pid and slot='service' and entity_id=v_entity and state in ('writing','abandoning')) then raise exception 'PUBLICATION_RECONCILIATION_REQUIRED'; end if;
   update public.services set name=coalesce(v_change->>'name',s.name),description=case when v_change?'description' then v_change->>'description' else s.description end,price=coalesce((v_change->>'price')::numeric,s.price),duration_minutes=coalesce((v_change->>'duration_minutes')::integer,s.duration_minutes),deposit_amount=coalesce((v_change->>'deposit_amount')::numeric,s.deposit_amount),is_active=coalesce((v_change->>'is_active')::boolean,s.is_active)
   where service_id=v_entity returning * into s;
  end if;
  if s.deposit_amount>s.price then raise exception 'INVALID_DEPOSIT'; end if;
 elsif p_action='save_brand' then
  if v_slot not in ('logo','profile') or v_approve is null or not (p_input?'assetId') then raise exception 'INVALID_PUBLIC_MEDIA'; end if;
  if exists(select 1 from subscriptions.public_media_publications where photographer_id=pid and slot=v_slot and entity_id=v_entity and state in ('writing','abandoning')) then raise exception 'PUBLICATION_RECONCILIATION_REQUIRED'; end if;
 else
  select * into t from subscriptions.business_media_attachments where photographer_id=pid and slot=v_slot and entity_id=v_entity;
  if not found then raise exception 'DRAFT_NOT_FOUND'; end if;
  if p_action='begin_publication' then
   if t.asset_id is distinct from v_asset or not t.approved then raise exception 'PUBLICATION_CONFIRMATION_REQUIRED'; end if;
   return subscriptions.begin_public_media_publication(pid,t.asset_id,v_entity,(p_input->>'operationKey')::uuid,(p_input->>'expectedPublicationId')::uuid,v_approve);
  elsif p_action='commit_publication' then
   select * into r from subscriptions.public_media_publications where photographer_id=pid and slot=v_slot and entity_id=v_entity and asset_id=t.asset_id and publication_id=(p_input->>'publicationId')::uuid;
   if not found or not t.approved then raise exception 'PUBLICATION_NOT_FOUND'; end if;
   r:=subscriptions.commit_public_media_publication(pid,r.publication_id,(p_input->>'size')::bigint,p_input->>'sha256',p_input->>'etag'); return to_jsonb(r);
  else raise exception 'INVALID_PUBLIC_MEDIA'; end if;
 end if;
 select * into t from subscriptions.business_media_attachments where photographer_id=pid and slot=v_slot and entity_id=v_entity;
 if p_input?'assetId' then
  if v_asset is null then
   delete from subscriptions.business_media_attachments where photographer_id=pid and slot=v_slot and entity_id=v_entity;
  else
   select * into a from subscriptions.public_media_assets where photographer_id=pid and slot=v_slot and asset_id=v_asset and state='draft';
   if not found then raise exception 'DRAFT_NOT_FOUND'; end if;
   if v_slot='service' and s.is_active and v_approve is distinct from true then raise exception 'PUBLICATION_CONFIRMATION_REQUIRED'; end if;
   insert into subscriptions.business_media_attachments(photographer_id,slot,entity_id,asset_id,approved)
   values(pid,v_slot,v_entity,v_asset,case when v_slot='service' then s.is_active and coalesce(v_approve,false) else v_approve end)
   on conflict(photographer_id,slot,entity_id) do update set asset_id=excluded.asset_id,approved=excluded.approved;
  end if;
  -- Never persist signed URLs. Existing legacy objects require later inventory reconciliation.
  if v_slot='service' then update public.services set image_url=null where service_id=v_entity returning * into s;
  elsif v_slot='logo' then update public.photographer_profiles set logo_url=null where photographer_id=pid;
  else update public.photographer_profiles set profile_image_url=null where photographer_id=pid; end if;
 elsif v_slot='service' and t.asset_id is not null then
  if s.is_active and not t.approved then
   if v_approve is distinct from true then raise exception 'PUBLICATION_CONFIRMATION_REQUIRED'; end if;
   update subscriptions.business_media_attachments set approved=true where photographer_id=pid and slot=v_slot and entity_id=v_entity;
  elsif not s.is_active then update subscriptions.business_media_attachments set approved=false where photographer_id=pid and slot=v_slot and entity_id=v_entity; end if;
 end if;
 if not subscriptions.public_media_publication_eligible(pid,v_slot,v_entity) then
  for r in select * from subscriptions.public_media_publications where photographer_id=pid and slot=v_slot and entity_id=v_entity and state='live' loop
   perform subscriptions.withdraw_public_media_publication(pid,r.publication_id,true);
  end loop;
 end if;
 if v_slot='service' then return to_jsonb(s); end if;
 return jsonb_build_object('slot',v_slot,'entity_id',v_entity,'asset_id',v_asset);
end $$;
revoke all on function subscriptions.business_media_runtime(uuid,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function subscriptions.business_media_runtime(uuid,text,jsonb) to lensflow_v2_gallery_runtime;

-- Verified linked client, active service, approved retained live derivative.
-- Not an anonymous RPC and never returns private draft keys.
create function subscriptions.client_service_media_runtime(p_user uuid,p_pid uuid)
returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('service_id',q.entity_id,'publication_id',q.publication_id,'key',q.public_key)), '[]'::jsonb)
 from subscriptions.public_media_publications q join subscriptions.storage_objects o on o.object_id=q.object_id
 where q.photographer_id=p_pid and q.slot='service' and q.state='live' and o.photographer_id=p_pid and o.provider='r2' and o.bucket_name='lensflow-v2-public-media' and o.purpose='service' and o.entity_id=q.entity_id and o.object_key=q.public_key and o.state='retained'
 and subscriptions.public_media_publication_eligible(p_pid,'service',q.entity_id)
 and exists(select 1 from subscriptions.storage_inventory_state where photographer_id=p_pid)
 and not exists(select 1 from subscriptions.gallery_storage_pilots where photographer_id=p_pid and enabled)
 and exists(select 1 from public.clients c join public.profiles p on p.user_id=c.user_id where c.photographer_id=p_pid and c.user_id=p_user and p.role='client');
$$;
revoke all on function subscriptions.client_service_media_runtime(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function subscriptions.client_service_media_runtime(uuid,uuid) to lensflow_v2_gallery_runtime;
