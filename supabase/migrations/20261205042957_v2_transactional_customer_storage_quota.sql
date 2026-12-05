-- V2.3.8b: logical customer admission and separate physical headroom.
-- Physical liability includes retained and pending-delete objects and all
-- conservative upload/processing reservations. Pilot keeps its original cap.
create function subscriptions.assert_storage_physical_capacity(p_pid uuid,p_extra bigint,p_pilot_limit bigint default null)
returns void language plpgsql set search_path='' as $$
declare v_cap numeric;
begin
 if p_extra is null or p_extra<0 then raise exception 'INVALID_STORAGE_USAGE'; end if;
 perform subscriptions.lock_resource_usage(p_pid);
 v_cap:=case when p_pilot_limit is not null then p_pilot_limit::numeric else subscriptions.quota_limit(p_pid,'storage_bytes')::numeric*3+67108864 end;
 if subscriptions.registered_storage_bytes(p_pid)::numeric+subscriptions.reserved_storage_bytes(p_pid)::numeric+p_extra>v_cap then
  raise exception using errcode='P0001',message='STORAGE_PHYSICAL_CAPACITY_EXCEEDED';
 end if;
end $$;
revoke all on function subscriptions.assert_storage_physical_capacity(uuid,bigint,bigint) from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime;

-- Call under tenant lock. Public image preparation consumes only bounded
-- physical capacity; the final attachment checks the actual normalized delta.
-- Gallery reservation admission includes each in-flight original once.
create function subscriptions.assert_customer_storage_growth(p_pid uuid,p_extra bigint)
returns void language plpgsql set search_path='' as $$
declare v jsonb; v_used numeric; v_pending numeric;
begin
 if p_extra is null or p_extra<0 then raise exception 'INVALID_STORAGE_USAGE'; end if;
 perform subscriptions.lock_resource_usage(p_pid);
 v:=subscriptions.customer_storage_accounting(p_pid);
 if v->>'measurement_status'<>'verified' then raise exception 'STORAGE_INVENTORY_UNVERIFIED'; end if;
 v_used:=(v->>'customer_used_bytes')::numeric;
 v_pending:=(v->>'pending_gallery_bytes')::numeric;
 if v_used+v_pending+p_extra>subscriptions.quota_limit(p_pid,'storage_bytes') then
  raise exception using errcode='P0001',message='SUBSCRIPTION_QUOTA_EXCEEDED',detail='storage_bytes';
 end if;
end $$;
revoke all on function subscriptions.assert_customer_storage_growth(uuid,bigint) from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime;

-- AFTER trigger observes the actual insert/update (including upserts), not a
-- speculative INSERT which may become an UPDATE. Non-growing replacements
-- remain possible after downgrade; removals have no quota check.
create function subscriptions.enforce_attached_media_customer_quota()
returns trigger language plpgsql set search_path='' as $$
declare v_old bigint:=0; v_new bigint;
begin
 perform subscriptions.lock_resource_usage(new.photographer_id);
 if tg_op='UPDATE' then
  if old.photographer_id<>new.photographer_id then raise exception 'INVALID_PUBLIC_MEDIA'; end if;
  if old.asset_id=new.asset_id then return new; end if;
  select byte_size into strict v_old from subscriptions.public_media_assets where asset_id=old.asset_id and photographer_id=old.photographer_id;
 end if;
 select byte_size into strict v_new from subscriptions.public_media_assets where asset_id=new.asset_id and photographer_id=new.photographer_id and state='draft';
 if v_new>v_old then perform subscriptions.assert_customer_storage_growth(new.photographer_id,0); end if;
 return new;
end $$;
revoke all on function subscriptions.enforce_attached_media_customer_quota() from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime;
create trigger enforce_website_customer_storage after insert or update of asset_id on subscriptions.website_media_attachments for each row execute function subscriptions.enforce_attached_media_customer_quota();
create trigger enforce_portfolio_customer_storage after insert or update of asset_id on subscriptions.portfolio_media_attachments for each row execute function subscriptions.enforce_attached_media_customer_quota();
create trigger enforce_business_customer_storage after insert or update of asset_id on subscriptions.business_media_attachments for each row execute function subscriptions.enforce_attached_media_customer_quota();

CREATE OR REPLACE FUNCTION subscriptions.reserve_gallery_upload(p_photographer_id uuid, p_gallery_id uuid, p_operation_key uuid, p_size bigint, p_type text)
 RETURNS subscriptions.upload_reservations
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
 if exists(select 1 from subscriptions.gallery_storage_pilots where photographer_id=p_photographer_id and enabled) then
   -- Preserve pilot physical cap and its prior quota error contract.
   if subscriptions.registered_storage_bytes(p_photographer_id)::numeric+subscriptions.reserved_storage_bytes(p_photographer_id)::numeric+p_size::numeric*2>v_limit then
     raise exception using errcode='P0001',message='SUBSCRIPTION_QUOTA_EXCEEDED',detail='storage_bytes';
   end if;
 else
   perform subscriptions.assert_customer_storage_growth(p_photographer_id,p_size);
   perform subscriptions.assert_storage_physical_capacity(p_photographer_id,p_size*2);
 end if;
 v_now:=clock_timestamp();
 insert into subscriptions.upload_reservations(reservation_id,photographer_id,gallery_id,operation_key,byte_size,content_type,staging_key,final_key,created_at,sign_until,finalize_until,cleanup_after,updated_at)
 values(v_id,p_photographer_id,p_gallery_id,p_operation_key,p_size,p_type,p_photographer_id::text||'/staging/'||v_id::text,
 p_photographer_id::text||'/'||p_gallery_id::text||'/'||v_id::text||'.'||v_ext,
 v_now,v_now+interval '15 minutes',v_now+interval '60 minutes',v_now+interval '75 minutes',v_now) returning * into v_row;
 return v_row;
end;
$function$
;

CREATE OR REPLACE FUNCTION subscriptions.claim_gallery_photo(p_photographer_id uuid, p_reservation_id uuid, p_preview_bytes bigint)
 RETURNS subscriptions.upload_reservations
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare r subscriptions.upload_reservations%rowtype;
begin
 if p_preview_bytes is null or p_preview_bytes not between 1 and 10485760 then raise exception 'INVALID_PREVIEW_SIZE'; end if;
 -- claim_gallery_upload uses the shared tenant revision lock. All changes
 -- below are in that transaction and roll back if preview quota is unavailable.
 r:=subscriptions.claim_gallery_upload(p_photographer_id,p_reservation_id);
 if r.content_type not like 'image/%' then raise exception 'PHOTO_REQUIRED'; end if;
 if exists(select 1 from subscriptions.gallery_storage_pilots where photographer_id=p_photographer_id and enabled) then
   if subscriptions.registered_storage_bytes(p_photographer_id)::numeric+subscriptions.reserved_storage_bytes(p_photographer_id)::numeric+p_preview_bytes>subscriptions.gallery_storage_admission_limit(p_photographer_id,r.gallery_id,r.content_type) then
     raise exception using errcode='P0001',message='SUBSCRIPTION_QUOTA_EXCEEDED',detail='storage_bytes';
   end if;
 else
   perform subscriptions.assert_customer_storage_growth(p_photographer_id,0);
   perform subscriptions.assert_storage_physical_capacity(p_photographer_id,p_preview_bytes);
 end if;
 update subscriptions.upload_reservations set preview_bytes=p_preview_bytes,media_id=gen_random_uuid(),updated_at=clock_timestamp()
 where reservation_id=p_reservation_id returning * into r;
 return r;
end;
$function$
;

CREATE OR REPLACE FUNCTION subscriptions.commit_gallery_upload(p_photographer_id uuid, p_reservation_id uuid, p_size bigint, p_type text, p_etag text)
 RETURNS subscriptions.upload_reservations
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
 -- Pending original already consumes its logical allocation. Recheck the
 -- current plan at commit so a downgrade cannot admit additional retained bytes.
 perform subscriptions.gallery_storage_admission_limit(p_photographer_id,v_row.gallery_id,v_row.content_type);
 if not exists(select 1 from subscriptions.gallery_storage_pilots where photographer_id=p_photographer_id and enabled) then
   perform subscriptions.assert_customer_storage_growth(p_photographer_id,0);
 end if;
 v_now:=clock_timestamp();
 insert into subscriptions.storage_objects(photographer_id,provider,bucket_name,object_key,purpose,entity_id,byte_size,content_type,provider_etag,verified_at)
 values(p_photographer_id,'r2','lensflow-v2-private-media',v_row.final_key,'original',v_row.gallery_id,p_size,p_type,p_etag,v_now) returning object_id into v_object;
 update subscriptions.upload_reservations set state='committed_cleanup',finalized_object_id=v_object,updated_at=v_now where reservation_id=p_reservation_id returning * into v_row;
 return v_row;
end;
$function$
;

CREATE OR REPLACE FUNCTION subscriptions.gallery_preview_runtime(p_user_id uuid, p_gallery_id uuid, p_media_id uuid, p_action text, p_input jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
   if exists(select 1 from subscriptions.gallery_storage_pilots where photographer_id=v_pid and enabled) then
     if subscriptions.registered_storage_bytes(v_pid)::numeric+subscriptions.reserved_storage_bytes(v_pid)::numeric+v_size>subscriptions.gallery_storage_admission_limit(v_pid,p_gallery_id,m.mime_type) then raise exception using errcode='P0001',message='SUBSCRIPTION_QUOTA_EXCEEDED',detail='storage_bytes'; end if;
   else
     perform subscriptions.gallery_storage_admission_limit(v_pid,p_gallery_id,m.mime_type);
     perform subscriptions.assert_storage_physical_capacity(v_pid,v_size);
   end if;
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
$function$
;

CREATE OR REPLACE FUNCTION subscriptions.allocate_public_media_draft(p_pid uuid, p_slot text, p_operation_key uuid, p_size bigint, p_sha256 text)
 RETURNS subscriptions.public_media_assets
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
 perform subscriptions.assert_storage_physical_capacity(p_pid,p_size);
 insert into subscriptions.public_media_assets(asset_id,photographer_id,slot,operation_key,draft_key,byte_size,content_sha256)
 values(v_id,p_pid,p_slot,p_operation_key,p_pid::text||'/drafts/'||p_slot||'/'||v_id::text||'.webp',p_size,p_sha256) returning * into a;
 return a;
end $function$
;

CREATE OR REPLACE FUNCTION subscriptions.begin_public_media_publication(p_pid uuid, p_asset uuid, p_entity uuid, p_operation uuid, p_expected uuid, p_confirm boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
 perform subscriptions.assert_storage_physical_capacity(p_pid,a.byte_size);
 insert into subscriptions.public_media_publications(publication_id,photographer_id,asset_id,slot,entity_id,operation_key,replaces_id,public_key,byte_size,content_sha256,state)
 values(v_id,p_pid,p_asset,a.slot,p_entity,p_operation,p_expected,p_pid::text||'/published/'||a.slot||'/'||p_entity::text||'/'||v_id::text||'.webp',a.byte_size,a.content_sha256,'writing') returning * into r;
 return jsonb_build_object('publication',to_jsonb(r),'claimed',true,'draft_key',a.draft_key,'draft_etag',v_etag);
end $function$
;

CREATE OR REPLACE FUNCTION subscriptions.website_media_runtime(p_user uuid, p_action text, p_input jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  perform subscriptions.assert_storage_physical_capacity(pid,v_size);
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
end $function$
;

CREATE OR REPLACE FUNCTION subscriptions.resource_usage_summary(p_photographer_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare
 v_entitlements jsonb;
 v_limits jsonb;
 v_usage subscriptions.resource_usage%rowtype;
 v_now timestamptz:=statement_timestamp();
 v_month date:=date_trunc('month',v_now at time zone 'UTC')::date;
 v_bookings bigint;
 v_storage jsonb;
 v_storage_used bigint;
 v_resources jsonb;
begin
 v_entitlements:=subscriptions.resolve_entitlements(p_photographer_id);
 v_limits:=v_entitlements->'quotas';
 select * into v_usage from subscriptions.resource_usage where photographer_id=p_photographer_id;
 if not found then raise exception 'RESOURCE_USAGE_UNAVAILABLE'; end if;
 select count(*) into v_bookings from subscriptions.booking_usage_events
 where photographer_id=p_photographer_id and usage_month=v_month;
 v_storage:=subscriptions.customer_storage_accounting(p_photographer_id);
 if v_storage->>'measurement_status'='verified' then
   v_storage_used:=(v_storage->>'customer_used_bytes')::bigint;
 end if;
 -- Customer contract deliberately excludes physical registered/reserved
 -- amounts. Only in-progress original gallery reservations reduce remaining.
 v_storage:=jsonb_build_object('measurement_status',v_storage->>'measurement_status',
   'accounting_model','retained_media_v2',
   'pending_upload_bytes',case when v_storage_used is not null then (v_storage->>'pending_gallery_bytes')::bigint end,
   'remaining',case when v_storage_used is not null then greatest((v_limits->>'storage_bytes')::bigint-v_storage_used-(v_storage->>'pending_gallery_bytes')::bigint,0) end);
 v_resources:=jsonb_build_object(
 'active_clients',subscriptions.usage_metric(v_usage.active_clients,(v_limits->>'active_clients')::bigint),
 'active_services',subscriptions.usage_metric(v_usage.active_services,(v_limits->>'active_services')::bigint),
 'active_galleries',subscriptions.usage_metric(v_usage.active_galleries,(v_limits->>'active_galleries')::bigint),
 'portfolio_items',subscriptions.usage_metric(v_usage.portfolio_items,(v_limits->>'portfolio_items')::bigint),
 'monthly_bookings',subscriptions.usage_metric(v_bookings,(v_limits->>'monthly_bookings')::bigint)
    ||jsonb_build_object('period_start',v_month,'resets_at',((v_month+interval '1 month') at time zone 'UTC')),
 'storage_bytes',subscriptions.usage_metric(v_storage_used,(v_limits->>'storage_bytes')::bigint)||v_storage
 );
 return jsonb_build_object('photographer_id',p_photographer_id,'as_of',v_now,
 'plan_code',v_entitlements->>'plan_code','assignment_source',v_entitlements->>'assignment_source',
 'resolution_reason',v_entitlements->>'resolution_reason','resources',v_resources);
end;
$function$
;
