-- Avoid PL/pgSQL row-variable collisions in portfolio list query.
CREATE OR REPLACE FUNCTION subscriptions.portfolio_media_runtime(p_user uuid, p_action text, p_input jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare pid uuid; a subscriptions.public_media_assets%rowtype; i public.portfolio_items%rowtype; m public.media%rowtype; r subscriptions.public_media_publications%rowtype; t subscriptions.portfolio_media_attachments%rowtype; v_asset uuid; v_source uuid; v_op uuid; v_etag text; v_pub boolean; v_id uuid;
begin
 select pp.photographer_id into pid from public.photographer_profiles pp join public.profiles p on p.user_id=pp.user_id where pp.user_id=p_user and p.role='photographer';
 if pid is null then raise exception 'PHOTOGRAPHER_REQUIRED'; end if;
 perform subscriptions.lock_resource_usage(pid);
 if not exists(select 1 from subscriptions.storage_inventory_state where photographer_id=pid) or exists(select 1 from subscriptions.gallery_storage_pilots where photographer_id=pid and enabled) then raise exception 'STORAGE_INVENTORY_UNVERIFIED'; end if;
 if p_action='list' then
  return coalesce((select jsonb_agg(jsonb_build_object('portfolio_id',attachment_row.portfolio_id,'asset_id',draft_row.asset_id,'draft_key',draft_row.draft_key,'publication_id',(select publication_id from subscriptions.public_media_publications q where q.photographer_id=pid and q.slot='portfolio' and q.entity_id=attachment_row.portfolio_id and q.state='live'),'visible',subscriptions.public_media_target_visible(pid,'portfolio',attachment_row.portfolio_id))) from subscriptions.portfolio_media_attachments attachment_row join subscriptions.public_media_assets draft_row on draft_row.asset_id=attachment_row.asset_id and draft_row.photographer_id=pid and draft_row.state='draft' where attachment_row.photographer_id=pid),'[]'::jsonb);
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
end $function$
;
