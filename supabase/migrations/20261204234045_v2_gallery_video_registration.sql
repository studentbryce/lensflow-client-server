-- V2.3.6b: atomic video media registration through a dedicated runtime.
-- No video processing dependency, credential or activation flag is set here.
create function subscriptions.commit_gallery_video(p_photographer_id uuid,p_reservation_id uuid,p_file_name text,p_size bigint,p_type text,p_etag text)
returns subscriptions.upload_reservations language plpgsql set search_path='' as $$
declare r subscriptions.upload_reservations%rowtype; v_mid uuid;
begin
 perform subscriptions.lock_resource_usage(p_photographer_id);
 select * into r from subscriptions.upload_reservations where photographer_id=p_photographer_id and reservation_id=p_reservation_id;
 if not found then raise exception 'RESERVATION_NOT_FOUND'; end if;
 if r.content_type not in ('video/mp4','video/quicktime','video/webm') or r.preview_bytes<>0 then raise exception 'VIDEO_REQUIRED'; end if;
 if r.state in ('committed_cleanup','completed') and r.media_id is not null then return r; end if;
 if r.state<>'finalizing' or r.media_id is not null or r.recovery_started_at is not null then raise exception 'RESERVATION_NOT_FINALIZABLE'; end if;
 if p_file_name is null or length(btrim(p_file_name)) not between 1 and 255 or p_file_name ~ '[[:cntrl:]]' then raise exception 'INVALID_FILE'; end if;
 v_mid:=gen_random_uuid();
 r:=subscriptions.commit_gallery_upload(p_photographer_id,p_reservation_id,p_size,p_type,p_etag);
 insert into public.media(media_id,gallery_id,photographer_id,file_name,storage_path,media_type,mime_type,file_size,thumbnail_path,is_downloadable,storage_provider)
 values(v_mid,r.gallery_id,p_photographer_id,btrim(p_file_name),r.final_key,'video',p_type,p_size,null,true,'r2');
 update subscriptions.upload_reservations set media_id=v_mid,updated_at=clock_timestamp() where reservation_id=p_reservation_id returning * into r;
 return r;
end;
$$;
revoke all on function subscriptions.commit_gallery_video(uuid,uuid,text,bigint,text,text) from public,anon,authenticated,service_role;

create function subscriptions.gallery_video_runtime(p_user_id uuid,p_gallery_id uuid,p_action text,p_input jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_pid uuid; v_rid uuid; r subscriptions.upload_reservations%rowtype;
begin
 select pp.photographer_id into v_pid from public.photographer_profiles pp
 join public.profiles p on p.user_id=pp.user_id
 join public.galleries g on g.photographer_id=pp.photographer_id
 where pp.user_id=p_user_id and p.role='photographer' and g.gallery_id=p_gallery_id;
 if not found then raise exception 'GALLERY_NOT_FOUND'; end if;
 if p_action='reserve' then
   if p_input->>'type' not in ('video/mp4','video/quicktime','video/webm') then raise exception 'VIDEO_REQUIRED'; end if;
   r:=subscriptions.reserve_gallery_upload(v_pid,p_gallery_id,(p_input->>'operationKey')::uuid,(p_input->>'size')::bigint,p_input->>'type');
   return to_jsonb(r);
 end if;
 v_rid:=(p_input->>'reservationId')::uuid;
 select * into r from subscriptions.upload_reservations where reservation_id=v_rid and photographer_id=v_pid and gallery_id=p_gallery_id;
 if not found then raise exception 'RESERVATION_NOT_FOUND'; end if;
 if r.content_type not in ('video/mp4','video/quicktime','video/webm') then raise exception 'VIDEO_REQUIRED'; end if;
 case p_action
 when 'get' then null;
 when 'claim' then r:=subscriptions.claim_gallery_upload(v_pid,v_rid);
 when 'commit' then r:=subscriptions.commit_gallery_video(v_pid,v_rid,p_input->>'fileName',(p_input->>'size')::bigint,p_input->>'type',p_input->>'etag');
 when 'cancel' then r:=subscriptions.cancel_gallery_upload(v_pid,v_rid);
 else raise exception 'INVALID_UPLOAD_ACTION';
 end case;
 return to_jsonb(r);
end;
$$;
revoke all on function subscriptions.gallery_video_runtime(uuid,uuid,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function subscriptions.gallery_video_runtime(uuid,uuid,text,jsonb) to lensflow_v2_gallery_runtime;
