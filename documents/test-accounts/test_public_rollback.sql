-- EF.07.6g.7f.3: anonymous publication policy regression.
-- LensFlow_V2 ONLY (dlkgkjhshybzhydfarhg); entire file in one request.
-- Privileged fixture preparation, then SET LOCAL ROLE anon for assertions.
-- No real media, no HTTP calls, no persistent publication or fixture changes.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $audit$
DECLARE
  pa uuid := 'c1175fd3-31cf-406e-9bf1-ac66d7c2fbcc';
  pb uuid := '14d412f6-f636-4d99-890b-17c039a2fde6';
  p uuid;
  s text;
  phase integer;
  selected uuid;
  expected uuid[];
  actual uuid[];
  t record;
  private_table text;
  n integer;
  results jsonb := '[]'::jsonb;
  failures integer := 0;
  passes integer := 0;
  gaps integer := 0;
  label text;
  matched boolean;
  observed boolean;
  review_id_fixture uuid;
  review_name text;
  status_value public.review_status;
  row_json jsonb;
BEGIN
  IF (SELECT count(*) FROM auth.users) <> 4 OR
     (SELECT count(*) FROM auth.users WHERE id IN (
       '406e9fef-99c7-499f-a31c-a53e05e1865c','0d062ade-8b4e-47c0-b388-cf5bed73da68',
       '2cb4fcb6-92e6-4ef9-be2f-29556bf70808','372518b6-6e4b-4444-8ef4-7795edc00fbc')
       AND raw_app_meta_data->'lensflow_test_fixture'='true'::jsonb
       AND email_confirmed_at IS NOT NULL) <> 4
     OR (SELECT count(*) FROM public.photographer_profiles) <> 2
     OR (SELECT count(*) FROM public.photographer_profiles WHERE NOT published AND
       ((photographer_id=pa AND user_id='406e9fef-99c7-499f-a31c-a53e05e1865c' AND slug='lensflow-test-studio-a')
       OR (photographer_id=pb AND user_id='0d062ade-8b4e-47c0-b388-cf5bed73da68' AND slug='lensflow-test-studio-b'))) <> 2
     OR (SELECT count(*) FROM public.clients WHERE
       (client_id='e4eedc0c-5a41-4200-bce6-0098d453880b' AND photographer_id=pa AND user_id='2cb4fcb6-92e6-4ef9-be2f-29556bf70808')
       OR (client_id='c7d21015-fe9b-49dc-89ed-43a735bfe177' AND photographer_id=pb AND user_id='372518b6-6e4b-4444-8ef4-7795edc00fbc')) <> 2
     OR (SELECT count(*) FROM public.services) <> 6
     OR (SELECT count(*) FROM public.website_settings) <> 2
     OR (SELECT count(*) FROM public.website_content) <> 2
     OR (SELECT count(*) FROM public.reviews) <> 2
     OR EXISTS (SELECT 1 FROM public.portfolio_items)
     OR EXISTS (SELECT 1 FROM public.website_featured_reviews)
  THEN RAISE EXCEPTION 'Unexpected fixture baseline; abort'; END IF;

  -- Serialize publication tests; lock only tables that this script modifies.
  PERFORM pg_advisory_xact_lock(612030766);
  LOCK TABLE public.photographer_profiles,public.services,public.website_content,
    public.portfolio_items,public.website_featured_reviews,public.reviews
    IN SHARE ROW EXCLUSIVE MODE;

  FOREACH p IN ARRAY ARRAY[pa,pb] LOOP
    s := CASE WHEN p=pa THEN 'a' ELSE 'b' END;
    IF (SELECT count(*) FROM public.services WHERE photographer_id=p AND is_active
      AND service_id IN (SELECT md5('lensflow-v2-seed-v1:'||s||':services:'||i)::uuid FROM generate_series(1,3) i))<>3
      OR NOT EXISTS (SELECT 1 FROM public.website_settings WHERE photographer_id=p AND website_id=md5('lensflow-v2-seed-v1:'||s||':website_settings:1')::uuid)
      OR NOT EXISTS (SELECT 1 FROM public.website_content WHERE photographer_id=p AND published AND content_id=md5('lensflow-v2-seed-v1:'||s||':website_content:1')::uuid)
      OR NOT EXISTS (SELECT 1 FROM public.reviews WHERE photographer_id=p AND status='approved' AND review_id=md5('lensflow-v2-seed-v1:'||s||':reviews:1')::uuid)
    THEN RAISE EXCEPTION 'Seed IDs or states differ'; END IF;
    UPDATE public.services SET is_active=false WHERE photographer_id=p AND service_id=md5('lensflow-v2-seed-v1:'||s||':services:3')::uuid;
    INSERT INTO public.website_content(content_id,photographer_id,section,title,content,published,display_order)
      VALUES(md5('lensflow-public-audit:'||s||':hidden-content')::uuid,p,'about','Synthetic hidden content','Rollback only',false,99);
    FOR n IN 1..2 LOOP
      INSERT INTO public.portfolio_items(portfolio_id,photographer_id,title,media_url,published,display_order)
        VALUES(md5('lensflow-public-audit:'||s||':portfolio:'||n)::uuid,p,'Synthetic portfolio metadata',
        'https://example.invalid/rollback-only.jpg',n=1,n);
    END LOOP;
    INSERT INTO public.website_featured_reviews(photographer_id,review_id,display_order)
      VALUES(p,md5('lensflow-v2-seed-v1:'||s||':reviews:1')::uuid,1);
  END LOOP;

  -- Five phases: initial private, A public, private again, B public, private again.
  FOR phase IN 1..5 LOOP
    selected := CASE phase WHEN 2 THEN pa WHEN 4 THEN pb ELSE NULL END;
    UPDATE public.photographer_profiles SET published=(photographer_id IS NOT DISTINCT FROM selected)
      WHERE photographer_id IN (pa,pb);
    PERFORM set_config('request.jwt.claim.sub','',true);
    PERFORM set_config('request.jwt.claim.role','anon',true);
    PERFORM set_config('request.jwt.claims','{"role":"anon"}',true);
    EXECUTE 'SET LOCAL ROLE anon';
    IF current_user <> 'anon' OR auth.uid() IS NOT NULL THEN RAISE EXCEPTION 'Anonymous role preflight failed'; END IF;

    -- Exact unfiltered visible IDs; not just counts.
    s := CASE WHEN selected=pa THEN 'a' ELSE 'b' END;
    FOR t IN SELECT * FROM (VALUES
      ('photographer_profiles','photographer_id',ARRAY[selected]),
      ('services','service_id',ARRAY[md5('lensflow-v2-seed-v1:'||s||':services:1')::uuid,md5('lensflow-v2-seed-v1:'||s||':services:2')::uuid]),
      ('website_settings','website_id',ARRAY[md5('lensflow-v2-seed-v1:'||s||':website_settings:1')::uuid]),
      ('website_content','content_id',ARRAY[md5('lensflow-v2-seed-v1:'||s||':website_content:1')::uuid]),
      ('portfolio_items','portfolio_id',ARRAY[md5('lensflow-public-audit:'||s||':portfolio:1')::uuid]),
      ('reviews','review_id',ARRAY[md5('lensflow-v2-seed-v1:'||s||':reviews:1')::uuid]),
      ('website_featured_reviews','review_id',ARRAY[md5('lensflow-v2-seed-v1:'||s||':reviews:1')::uuid])
    ) v(tbl,field,ids) LOOP
      SELECT coalesce(array_agg(x ORDER BY x),'{}'::uuid[]) INTO expected FROM unnest(t.ids) x WHERE selected IS NOT NULL;
      EXECUTE format('SELECT coalesce(array_agg(%I ORDER BY %I),%L::uuid[]) FROM public.%I',t.field,t.field,'{}',t.tbl) INTO actual;
      matched := actual=expected;
      results:=results||jsonb_build_array(jsonb_build_object('phase',phase,'test',t.tbl||' exact public IDs','pass',matched));
      IF matched THEN passes:=passes+1; ELSE failures:=failures+1; END IF;
    END LOOP;

    -- RPCs for each studio, including explicit field allowlists and abbreviated names.
    FOREACH p IN ARRAY ARRAY[pa,pb] LOOP
      s := CASE WHEN p=pa THEN 'a' ELSE 'b' END;
      review_id_fixture := md5('lensflow-v2-seed-v1:'||s||':reviews:1')::uuid;
      review_name := CASE WHEN p=pa THEN 'Sam W.' ELSE 'Jordan P.' END;
      FOREACH label IN ARRAY ARRAY['get_public_reviews','get_featured_reviews'] LOOP
        EXECUTE format('SELECT coalesce(jsonb_agg(to_jsonb(r)),%L::jsonb) FROM public.%I($1) r','[]',label) INTO row_json USING p;
        IF p IS DISTINCT FROM selected THEN matched:=row_json='[]'::jsonb;
        ELSE
          matched:=jsonb_array_length(row_json)=1 AND row_json->0->>'review_id'=review_id_fixture::text
            AND row_json->0->>'photographer_id'=p::text AND row_json->0->>'display_name'=review_name
            AND ((row_json->0) - ARRAY['review_id','photographer_id','rating','comment','created_at','display_name'] -
              CASE WHEN label='get_featured_reviews' THEN ARRAY['display_order'] ELSE ARRAY[]::text[] END)='{}'::jsonb;
        END IF;
        matched:=coalesce(matched,false);
        results:=results||jsonb_build_array(jsonb_build_object('phase',phase,'test',label||' studio '||s,'pass',matched));
        IF matched THEN passes:=passes+1; ELSE failures:=failures+1; END IF;
      END LOOP;
    END LOOP;

    -- Private SELECT must fail with insufficient privilege, not merely empty rows.
    FOREACH private_table IN ARRAY ARRAY['availability_exceptions','availability_rules','bookings','calendar_integrations','clients','conversations','galleries','invoice_items','invoices','media','media_favourites','messages','notifications','payments','photographer_payment_settings','photographer_stripe_accounts','profiles'] LOOP
      matched:=false;
      BEGIN
        EXECUTE format('SELECT count(*) FROM public.%I',private_table) INTO n;
      EXCEPTION WHEN insufficient_privilege THEN matched:=true;
      END;
      results:=results||jsonb_build_array(jsonb_build_object('phase',phase,'test','private SELECT '||private_table,'pass',matched));
      IF matched THEN passes:=passes+1; ELSE failures:=failures+1; END IF;
    END LOOP;

    -- No anonymous write grants, including column-level insert/update privileges.
    SELECT NOT EXISTS (
      SELECT 1 FROM pg_class c JOIN pg_namespace ns ON ns.oid=c.relnamespace
      WHERE ns.nspname='public' AND c.relkind='r' AND
      (has_table_privilege(current_user,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE')
        OR has_any_column_privilege(current_user,c.oid,'INSERT,UPDATE'))
    ) INTO matched;
    results:=results||jsonb_build_array(jsonb_build_object('phase',phase,'test','no anonymous write grants','pass',matched));
    IF matched THEN passes:=passes+1; ELSE failures:=failures+1; END IF;

    IF selected IS NOT NULL THEN
      -- Known data-minimization gaps; diagnostic only, not passing security checks.
      SELECT EXISTS(SELECT 1 FROM public.photographer_profiles WHERE photographer_id=selected AND user_id IS NOT NULL) INTO observed;
      results:=results||jsonb_build_array(jsonb_build_object('phase',phase,'test','RLS-05 internal profile owner visible','gap_observed',observed));
      IF observed THEN gaps:=gaps+1; END IF;
      SELECT EXISTS(SELECT 1 FROM public.reviews WHERE photographer_id=selected AND client_id IS NOT NULL AND booking_id IS NOT NULL) INTO observed;
      results:=results||jsonb_build_array(jsonb_build_object('phase',phase,'test','RLS-06 internal review references visible','gap_observed',observed));
      IF observed THEN gaps:=gaps+1; END IF;
    END IF;
    EXECUTE 'RESET ROLE';

    -- On each published studio, exercise non-approved review states.
    IF selected IS NOT NULL THEN
      review_id_fixture:=md5('lensflow-v2-seed-v1:'||CASE WHEN selected=pa THEN 'a' ELSE 'b' END||':reviews:1')::uuid;
      FOREACH status_value IN ARRAY ARRAY['pending','rejected']::public.review_status[] LOOP
        UPDATE public.reviews SET status=status_value WHERE review_id=review_id_fixture;
        EXECUTE 'SET LOCAL ROLE anon';
        SELECT NOT EXISTS(SELECT 1 FROM public.reviews WHERE review_id=review_id_fixture) INTO matched;
        results:=results||jsonb_build_array(jsonb_build_object('phase',phase,'test',status_value::text||' review hidden','pass',matched));
        IF matched THEN passes:=passes+1; ELSE failures:=failures+1; END IF;
        SELECT NOT EXISTS(SELECT 1 FROM public.website_featured_reviews WHERE review_id=review_id_fixture) INTO matched;
        results:=results||jsonb_build_array(jsonb_build_object('phase',phase,'test',status_value::text||' featured association hidden','pass',matched));
        IF matched THEN passes:=passes+1; ELSE failures:=failures+1; END IF;
        FOREACH label IN ARRAY ARRAY['get_public_reviews','get_featured_reviews'] LOOP
          EXECUTE format('SELECT NOT EXISTS(SELECT 1 FROM public.%I($1))',label) INTO matched USING selected;
          results:=results||jsonb_build_array(jsonb_build_object('phase',phase,'test',status_value::text||' '||label||' hidden','pass',matched));
          IF matched THEN passes:=passes+1; ELSE failures:=failures+1; END IF;
        END LOOP;
        EXECUTE 'RESET ROLE';
      END LOOP;
      UPDATE public.reviews SET status='approved' WHERE review_id=review_id_fixture;
      -- Some moderation triggers remove featured associations when approval is lost.
      INSERT INTO public.website_featured_reviews(photographer_id,review_id,display_order)
        VALUES(selected,review_id_fixture,1) ON CONFLICT (photographer_id,review_id) DO NOTHING;
    END IF;
  END LOOP;
  PERFORM set_config('lensflow.public.audit',jsonb_build_object('passed',passes,'failed',failures,'gap_probes',4,'gaps_observed',gaps,'results',results)::text,true);
END
$audit$;
SELECT current_setting('lensflow.public.audit')::jsonb AS audit_results;
ROLLBACK;
