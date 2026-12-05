-- Save website text, exact private attachments, and visibility in one transaction.
-- Publication object creation follows separately; old current derivative stays
-- live until replacement commit. Legacy URLs are never populated with signed URLs.
create function subscriptions.save_website_media_runtime(p_user uuid,p_body jsonb)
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
 for r in select * from subscriptions.public_media_publications where photographer_id=pid and state='live' and not subscriptions.public_media_target_visible(pid,slot,entity_id) loop
  perform subscriptions.withdraw_public_media_publication(pid,r.publication_id,true);
 end loop;
 return jsonb_build_object('profile',jsonb_build_object('photographer_id',prof.photographer_id,'business_name',prof.business_name,'slug',prof.slug,'published',prof.published),'about_id',c.content_id);
end $$;
revoke all on function subscriptions.save_website_media_runtime(uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function subscriptions.save_website_media_runtime(uuid,jsonb) to lensflow_v2_gallery_runtime;
