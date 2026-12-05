-- A cleanup claim must block an outstanding commit as well as a new writer.
alter table subscriptions.public_media_assets drop constraint public_media_assets_state_check;
alter table subscriptions.public_media_assets add constraint public_media_assets_state_check
 check(state in ('allocated','writing','draft','abandoning','deleting','deleted'));

create or replace function subscriptions.reserved_storage_bytes(p_photographer_id uuid)
returns bigint language sql stable set search_path='' as $$
 select (coalesce((select sum(case when state in ('reserved','finalizing') then byte_size*2+preview_bytes
 when state in ('committed_cleanup','cancelled_cleanup') then byte_size+preview_bytes else 0 end)
 from subscriptions.upload_reservations where photographer_id=p_photographer_id),0)
 +coalesce((select sum(byte_size) from subscriptions.gallery_preview_revisions where photographer_id=p_photographer_id and state='pending'),0)
 +coalesce((select sum(byte_size) from subscriptions.public_media_assets where photographer_id=p_photographer_id and state in ('allocated','writing','abandoning')),0))::bigint;
$$;


create or replace function subscriptions.remove_public_media_draft(p_pid uuid,p_asset_id uuid,p_action text)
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
   if a.state in ('allocated','writing') then update subscriptions.public_media_assets set state='abandoning',updated_at=clock_timestamp() where asset_id=p_asset_id returning * into a; end if;
   if a.state='draft' then
     update subscriptions.storage_objects set state='pending_delete' where object_id=a.object_id and state='retained';
     update subscriptions.public_media_assets set state='deleting',updated_at=clock_timestamp() where asset_id=p_asset_id returning * into a;
   end if;
   return a;
 end if;
 if a.state not in ('abandoning','deleting') then raise exception 'DRAFT_CLEANUP_UNVERIFIED'; end if;
 if a.object_id is not null then
   update subscriptions.storage_objects set state='deleted',deleted_at=clock_timestamp() where object_id=a.object_id and state='pending_delete';
   if not found then raise exception 'DRAFT_CLEANUP_UNVERIFIED'; end if;
 end if;
 update subscriptions.public_media_assets set state='deleted',updated_at=clock_timestamp() where asset_id=p_asset_id returning * into a;
 return a;
end $$;
revoke all on function subscriptions.remove_public_media_draft(uuid,uuid,text) from public,anon,authenticated,service_role,lensflow_v2_gallery_runtime;
