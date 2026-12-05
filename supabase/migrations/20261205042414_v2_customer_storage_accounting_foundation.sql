-- V2.3.8a: private customer accounting diagnostic, separate from physical allocations.
CREATE OR REPLACE FUNCTION subscriptions.customer_storage_accounting(p_pid uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare
 v_original bigint; v_draft bigint; v_unmatched_gallery bigint; v_unmatched_draft bigint;
 v_gallery_pending bigint; v_media_pending bigint; v_registered bigint; v_reserved bigint;
 v_customer bigint; v_verified boolean; v_legacy boolean; v_status text;
begin
 if p_pid is null or not exists(select 1 from public.photographer_profiles where photographer_id=p_pid) then raise exception 'PHOTOGRAPHER_REQUIRED'; end if;
 -- Count each retained original once, only when the business record matches.
 with matched as (
  select distinct o.object_id,o.byte_size
  from public.media m join subscriptions.storage_objects o
   on o.photographer_id=m.photographer_id and o.provider=m.storage_provider
   and o.object_key=m.storage_path and o.entity_id=m.gallery_id
   and o.byte_size=m.file_size and o.purpose='original' and o.state='retained'
   and o.bucket_name=case m.storage_provider when 'r2' then 'lensflow-v2-private-media' when 'supabase' then 'client-media' end
  where m.photographer_id=p_pid
 )
 select coalesce(sum(byte_size),0)::bigint into v_original from matched;
 select count(*) into v_unmatched_gallery from public.media m where m.photographer_id=p_pid and not exists(
  select 1 from subscriptions.storage_objects o where o.photographer_id=p_pid and o.provider=m.storage_provider
  and o.object_key=m.storage_path and o.entity_id=m.gallery_id and o.byte_size=m.file_size
  and o.purpose='original' and o.state='retained'
  and o.bucket_name=case m.storage_provider when 'r2' then 'lensflow-v2-private-media' when 'supabase' then 'client-media' end);
 -- An attached, independent optimized draft is the retained customer asset.
 -- Live publication copies, orphan drafts and previous versions never count.
 with attachments as (
  select asset_id,slot from subscriptions.website_media_attachments where photographer_id=p_pid
  union select asset_id,'portfolio' from subscriptions.portfolio_media_attachments where photographer_id=p_pid
  union select asset_id,slot from subscriptions.business_media_attachments where photographer_id=p_pid
 ), matched as (
  select distinct o.object_id,o.byte_size
  from attachments t join subscriptions.public_media_assets a on a.asset_id=t.asset_id and a.photographer_id=p_pid and a.slot=t.slot and a.state='draft'
  join subscriptions.storage_objects o on o.object_id=a.object_id and o.photographer_id=p_pid
   and o.provider='r2' and o.bucket_name='lensflow-v2-private-media' and o.purpose='draft'
   and o.entity_id=a.asset_id and o.object_key=a.draft_key and o.byte_size=a.byte_size and o.state='retained'
 )
 select coalesce(sum(byte_size),0)::bigint into v_draft from matched;
 with attachments as (
  select asset_id,slot from subscriptions.website_media_attachments where photographer_id=p_pid
  union select asset_id,'portfolio' from subscriptions.portfolio_media_attachments where photographer_id=p_pid
  union select asset_id,slot from subscriptions.business_media_attachments where photographer_id=p_pid
 )
 select count(*) into v_unmatched_draft from attachments t where not exists(
  select 1 from subscriptions.public_media_assets a join subscriptions.storage_objects o on o.object_id=a.object_id
  where a.asset_id=t.asset_id and a.photographer_id=p_pid and a.slot=t.slot and a.state='draft'
  and o.photographer_id=p_pid and o.provider='r2' and o.bucket_name='lensflow-v2-private-media' and o.purpose='draft'
  and o.entity_id=a.asset_id and o.object_key=a.draft_key and o.byte_size=a.byte_size and o.state='retained');
 select coalesce(sum(byte_size),0)::bigint into v_gallery_pending from subscriptions.upload_reservations
 where photographer_id=p_pid and state in ('reserved','finalizing');
 -- Conservative customer-side estimate while an image is being normalized:
 -- maximum 5 MiB output, or known draft bytes once allocated. Count each
 -- operation once, not its raw staging bytes plus its normalized draft.
 with pending as (
  select u.operation_key,coalesce(a.byte_size,5242880)::bigint as bytes
  from subscriptions.website_media_uploads u
  left join subscriptions.public_media_assets a on a.photographer_id=u.photographer_id and a.operation_key=u.operation_key and a.state in ('allocated','writing','draft')
  where u.photographer_id=p_pid and u.state in ('reserved','finalizing')
  union all
  select a.operation_key,a.byte_size from subscriptions.public_media_assets a
  where a.photographer_id=p_pid and a.state in ('allocated','writing')
  and not exists(select 1 from subscriptions.website_media_uploads u where u.photographer_id=p_pid and u.operation_key=a.operation_key and u.state in ('reserved','finalizing'))
 )
 select coalesce(sum(bytes),0)::bigint into v_media_pending from pending;
 v_registered:=subscriptions.registered_storage_bytes(p_pid);
 v_reserved:=subscriptions.reserved_storage_bytes(p_pid);
 v_customer:=v_original+v_draft;
 v_verified:=exists(select 1 from subscriptions.storage_inventory_state where photographer_id=p_pid)
 and not exists(select 1 from subscriptions.gallery_storage_pilots where photographer_id=p_pid and enabled);
 -- Legacy public URLs have not yet been reconciled to canonical ownership
 -- and attachment records. Never present an incomplete measurement as exact.
 v_legacy:=exists(select 1 from public.website_settings where photographer_id=p_pid and hero_image_url is not null)
 or exists(select 1 from public.website_content where photographer_id=p_pid and image_url is not null)
 or exists(select 1 from public.photographer_profiles where photographer_id=p_pid and (logo_url is not null or profile_image_url is not null))
 or exists(select 1 from public.services where photographer_id=p_pid and image_url is not null)
 or exists(select 1 from public.portfolio_items where photographer_id=p_pid and storage_provider='supabase');
 v_status:=case when not v_verified then 'unmeasured' when v_legacy or v_unmatched_gallery>0 or v_unmatched_draft>0 or v_customer>v_registered then 'reconciliation_required' else 'verified' end;
 return jsonb_build_object('measurement_status',v_status,
  'customer_used_bytes',case when v_status='verified' then v_customer end,
  'matched_original_bytes',v_original,'matched_attached_draft_bytes',v_draft,
  'pending_gallery_bytes',v_gallery_pending,'pending_public_media_estimate_bytes',v_media_pending,
  'registered_physical_bytes',v_registered,'reserved_physical_bytes',v_reserved,
  'allocated_physical_bytes',v_registered+v_reserved,
  'non_retained_allocation_bytes',case when v_status='verified' then v_registered+v_reserved-v_customer end,
  'unmatched_gallery_records',v_unmatched_gallery,'unmatched_draft_attachments',v_unmatched_draft,
  'legacy_public_media_requires_reconciliation',v_legacy);
end $function$
;
revoke all on function subscriptions.customer_storage_accounting(uuid) from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime;
