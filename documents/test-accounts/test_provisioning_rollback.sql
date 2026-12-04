begin;
set local lock_timeout='5s'; set local statement_timeout='30s';
-- V2 synthetic SQL smoke test. Execute only inside BEGIN/ROLLBACK.
do $$
declare
 a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); c uuid:=gen_random_uuid(); d uuid:=gen_random_uuid(); e uuid:=gen_random_uuid();
 studio uuid:='c1175fd3-31cf-406e-9bf1-ac66d7c2fbcc';
 studio_b uuid:='14d412f6-f636-4d99-890b-17c039a2fde6';
 old_client uuid:='2cb4fcb6-92e6-4ef9-be2f-29556bf70808';
 old_photo uuid:='406e9fef-99c7-499f-a31c-a53e05e1865c';
 r public.profiles%rowtype; t text; checks integer:=0;
begin
 if (select count(*) from auth.users)<>4 or (select count(*) from auth.users where raw_app_meta_data->'lensflow_test_fixture'='true'::jsonb)<>4 or not exists(select 1 from public.photographer_profiles where photographer_id=studio and user_id=old_photo and not published) or not exists(select 1 from public.clients where user_id=old_client and photographer_id=studio) then raise exception 'Unexpected fixture state'; end if;
 insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
 select x.id,x.id::text||'@example.invalid',x.confirmed,'{"provider":"email","providers":["email"]}'::jsonb,x.metadata from (values
 (a,now(),jsonb_build_object('signup_type','photographer','first_name','Smoke','last_name','Photo','business_name','Smoke Studio')),
 (b,now(),jsonb_build_object('signup_type','client','first_name','Smoke','last_name','Client','photographer_id',studio)),
 (c,null::timestamptz,jsonb_build_object('signup_type','photographer','first_name','Smoke','last_name','Unconfirmed','business_name','Smoke Studio')),
 (d,now(),jsonb_build_object('signup_type','administrator','first_name','Smoke','last_name','Invalid')),
 (e,now(),jsonb_build_object('signup_type','photographer','first_name','Smoke','last_name','Rollback','business_name','Smoke Collision'))
 ) x(id,confirmed,metadata);
 if (select count(*) from account_provisioning.registration_intents where user_id in(a,b,c,d,e))<>4 then raise exception 'Intent capture mismatch'; end if; checks:=checks+1;
 update auth.users set raw_user_meta_data='{"signup_type":"client"}' where id=a;
 update auth.users set raw_user_meta_data=jsonb_build_object('signup_type','photographer','photographer_id',studio_b) where id=b;
 update auth.users set raw_user_meta_data='{"signup_type":"photographer","first_name":"Smoke","last_name":"Late","business_name":"Late"}' where id=d;
 if exists(select 1 from account_provisioning.registration_intents where user_id=d) then raise exception 'Late intent created'; end if; checks:=checks+1;
 update public.photographer_profiles set slug='smoke-collision-'||e::text where photographer_id=studio_b;
 set local role authenticated;
 perform set_config('request.jwt.claim.sub',a::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',a,'role','authenticated')::text,true);
 foreach t in array array['profiles','clients','photographer_profiles'] loop
 begin execute format('insert into public.%I(user_id) values ($1)',t) using a; raise exception 'Direct insert succeeded'; exception when insufficient_privilege then checks:=checks+1; end;
 end loop;
 begin perform 1 from account_provisioning.registration_intents; raise exception 'Intent exposed'; exception when insufficient_privilege then checks:=checks+1; end;
 select * into r from public.complete_account_signup();
 if r.user_id is distinct from a or r.role is distinct from 'photographer' then raise exception 'Photographer mismatch'; end if; checks:=checks+1;
 select * into r from public.complete_account_signup();
 if r.user_id is distinct from a or r.role is distinct from 'photographer' then raise exception 'Retry mismatch'; end if; checks:=checks+1;
 perform set_config('request.jwt.claim.sub',b::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',b,'role','authenticated')::text,true);
 begin perform public.complete_account_signup(); raise exception 'Unpublished accepted'; exception when raise_exception then if sqlerrm<>'PHOTOGRAPHER_UNAVAILABLE' then raise; end if; checks:=checks+1; end;
 perform set_config('request.jwt.claim.sub',c::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',c,'role','authenticated')::text,true);
 begin perform public.complete_account_signup(); raise exception 'Unconfirmed accepted'; exception when raise_exception then if sqlerrm<>'ACCOUNT_VERIFICATION_REQUIRED' then raise; end if; checks:=checks+1; end;
 perform set_config('request.jwt.claim.sub',d::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',d,'role','authenticated')::text,true);
 begin perform public.complete_account_signup(); raise exception 'Missing intent accepted'; exception when raise_exception then if sqlerrm<>'ACCOUNT_SETUP_REQUIRED' then raise; end if; checks:=checks+1; end;
 perform set_config('request.jwt.claim.sub',e::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',e,'role','authenticated')::text,true);
 begin perform public.complete_account_signup(); raise exception 'Collision accepted'; exception when unique_violation then checks:=checks+1; end;
 perform set_config('request.jwt.claim.sub',old_client::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',old_client,'role','authenticated')::text,true);
 select * into r from public.complete_account_signup();
 if r.user_id is distinct from old_client or r.role is distinct from 'client' then raise exception 'Existing client failed'; end if; checks:=checks+1;
 perform set_config('request.jwt.claim.sub',old_photo::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',old_photo,'role','authenticated')::text,true);
 select * into r from public.complete_account_signup();
 if r.user_id is distinct from old_photo or r.role is distinct from 'photographer' then raise exception 'Existing photographer failed'; end if; checks:=checks+1;
 reset role;
 if exists(select 1 from public.profiles where user_id in(b,c,d,e)) then raise exception 'Partial profile'; end if; checks:=checks+1;
 if not exists(select 1 from account_provisioning.registration_intents where user_id=e) then raise exception 'Failed intent lost'; end if; checks:=checks+1;
 if (select count(*) from public.photographer_profiles where user_id=a and not published and business_name='Smoke Studio')<>1 or exists(select 1 from public.clients where user_id=a) or exists(select 1 from account_provisioning.registration_intents where user_id=a) then raise exception 'Photographer side effects'; end if; checks:=checks+1;
 update public.photographer_profiles set published=true where photographer_id=studio;
 set local role authenticated;
 perform set_config('request.jwt.claim.sub',b::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',b,'role','authenticated')::text,true);
 select * into r from public.complete_account_signup();
 if r.user_id is distinct from b or r.role is distinct from 'client' then raise exception 'Client failed'; end if; checks:=checks+1;
 select * into r from public.complete_account_signup();
 if r.user_id is distinct from b or r.role is distinct from 'client' then raise exception 'Client retry failed'; end if; checks:=checks+1;
 reset role;
 if (select count(*) from public.clients where user_id=b and photographer_id=studio)<>1 or exists(select 1 from public.photographer_profiles where user_id=b) or exists(select 1 from account_provisioning.registration_intents where user_id=b) then raise exception 'Client side effects'; end if; checks:=checks+1;
 set local role anon;
 begin perform public.complete_account_signup(); raise exception 'Anon accepted'; exception when insufficient_privilege then checks:=checks+1; end;
 reset role;
 if checks<>21 then raise exception 'Check count %',checks; end if;
end $$;
select '21 provisioning checks passed' as result;
rollback;
