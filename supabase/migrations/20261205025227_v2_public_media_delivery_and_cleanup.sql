-- V2.3.7i: private origin delivery and offline recovery.
CREATE OR REPLACE FUNCTION subscriptions.public_website_media_runtime(p_pid uuid, p_slug text, p_publication uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select coalesce(jsonb_agg(jsonb_build_object('photographer_id',q.photographer_id,'slot',q.slot,'entity_id',q.entity_id,'publication_id',q.publication_id,'public_key',q.public_key,'byte_size',q.byte_size,'content_sha256',q.content_sha256,'etag',o.provider_etag)), '[]'::jsonb)
 from subscriptions.public_media_publications q
 join subscriptions.storage_objects o on o.object_id=q.object_id
 join public.photographer_profiles p on p.photographer_id=q.photographer_id
 where q.photographer_id=p_pid and p.slug=p_slug and p.published
 and (p_publication is null or q.publication_id=p_publication)
 and q.state='live' and o.state='retained' and o.photographer_id=p_pid
 and o.provider='r2' and o.bucket_name='lensflow-v2-public-media'
 and o.purpose=case when q.slot in ('portfolio','service') then q.slot else 'website' end
 and o.entity_id=q.entity_id and o.object_key=q.public_key and o.byte_size=q.byte_size and o.content_type='image/webp' and o.provider_etag is not null
 and subscriptions.public_media_target_visible(p_pid,q.slot,q.entity_id)
 and subscriptions.public_media_publication_eligible(p_pid,q.slot,q.entity_id)
 and exists(select 1 from subscriptions.storage_inventory_state where photographer_id=p_pid)
 and not exists(select 1 from subscriptions.gallery_storage_pilots where photographer_id=p_pid and enabled);
$function$
;
revoke all on function subscriptions.public_website_media_runtime(uuid,text,uuid) from public,anon,authenticated,service_role;
grant execute on function subscriptions.public_website_media_runtime(uuid,text,uuid) to lensflow_v2_gallery_runtime;
CREATE OR REPLACE FUNCTION subscriptions.public_media_cleanup_runtime(p_pid uuid, p_kind text, p_id uuid, p_action text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare a subscriptions.public_media_assets%rowtype; q subscriptions.public_media_publications%rowtype;
begin
 if p_pid is null or p_id is null or p_action is null or p_action not in ('inspect','begin','complete') then raise exception 'INVALID_PUBLIC_MEDIA'; end if;
 perform subscriptions.lock_resource_usage(p_pid);
 if p_kind='publication' then
  q:=subscriptions.cleanup_public_media_publication(p_pid,p_id,p_action);
  return to_jsonb(q);
 elsif p_kind='draft' then
  select * into a from subscriptions.public_media_assets where photographer_id=p_pid and asset_id=p_id;
  if not found then raise exception 'DRAFT_NOT_FOUND'; end if;
  if p_action<>'inspect' and a.state<>'deleted' and exists(select 1 from subscriptions.website_media_uploads u where u.photographer_id=p_pid and u.operation_key=a.operation_key and u.state not in ('completed','cancelled')) then raise exception 'DRAFT_STAGE_CLEANUP_REQUIRED'; end if;
  a:=subscriptions.remove_public_media_draft(p_pid,p_id,p_action);
  return to_jsonb(a);
 end if;
 raise exception 'INVALID_PUBLIC_MEDIA';
end $function$
;
revoke all on function subscriptions.public_media_cleanup_runtime(uuid,text,uuid,text) from public,anon,authenticated,service_role;
grant execute on function subscriptions.public_media_cleanup_runtime(uuid,text,uuid,text) to lensflow_v2_gallery_runtime;
