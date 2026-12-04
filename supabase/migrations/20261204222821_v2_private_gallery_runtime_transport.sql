-- V2.3.6: dedicated server-side photo reservation transport.
-- NOLOGIN until the operator provisions a separate runtime password locally.
create role lensflow_v2_gallery_runtime nologin nosuperuser nocreatedb nocreaterole noinherit nobypassrls;
grant usage on schema subscriptions to lensflow_v2_gallery_runtime;

-- Private and narrowly granted, not a Data API RPC. The runtime credential
-- is trusted to pass the user id verified by Express requireAuth. The owner
-- function independently resolves photographer role and gallery ownership.
create function subscriptions.gallery_photo_runtime(p_user_id uuid,p_gallery_id uuid,p_action text,p_input jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 v_photographer_id uuid;
 v_reservation_id uuid;
 r subscriptions.upload_reservations%rowtype;
begin
 select pp.photographer_id into v_photographer_id from public.photographer_profiles pp
 join public.profiles p on p.user_id=pp.user_id
 join public.galleries g on g.photographer_id=pp.photographer_id
 where pp.user_id=p_user_id and p.role='photographer' and g.gallery_id=p_gallery_id;
 if not found then raise exception 'GALLERY_NOT_FOUND'; end if;
 if p_action='reserve' then
   if p_input->>'type' not in ('image/jpeg','image/png','image/webp') then raise exception 'PHOTO_REQUIRED'; end if;
   r:=subscriptions.reserve_gallery_upload(v_photographer_id,p_gallery_id,(p_input->>'operationKey')::uuid,(p_input->>'size')::bigint,p_input->>'type');
   return to_jsonb(r);
 end if;
 v_reservation_id:=(p_input->>'reservationId')::uuid;
 select * into r from subscriptions.upload_reservations where reservation_id=v_reservation_id and photographer_id=v_photographer_id and gallery_id=p_gallery_id;
 if not found then raise exception 'RESERVATION_NOT_FOUND'; end if;
 if r.content_type not like 'image/%' then raise exception 'PHOTO_REQUIRED'; end if;
 case p_action
 when 'get' then null;
 when 'claim' then r:=subscriptions.claim_gallery_photo(v_photographer_id,v_reservation_id,(p_input->>'previewBytes')::bigint);
 when 'commit' then r:=subscriptions.commit_gallery_photo(v_photographer_id,v_reservation_id,p_input->>'fileName',(p_input->>'size')::bigint,p_input->>'type',p_input->>'etag',(p_input->>'previewBytes')::bigint,p_input->>'previewEtag');
 when 'cancel' then r:=subscriptions.cancel_gallery_upload(v_photographer_id,v_reservation_id);
 else raise exception 'INVALID_UPLOAD_ACTION';
 end case;
 return to_jsonb(r);
end;
$$;
revoke all on function subscriptions.gallery_photo_runtime(uuid,uuid,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function subscriptions.gallery_photo_runtime(uuid,uuid,text,jsonb) to lensflow_v2_gallery_runtime;
comment on function subscriptions.gallery_photo_runtime(uuid,uuid,text,jsonb) is 'Server-only narrow photo runtime interface. Caller must supply authenticated user identity verified by Express. NOLOGIN role provisioned separately. Never exposed to browser roles.';
