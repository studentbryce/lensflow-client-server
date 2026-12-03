-- LensFlow V2 synthetic business fixtures. NOT a migration.
-- Execute only in project dlkgkjhshybzhydfarhg (LensFlow_V2).
-- For a dry run, change the final COMMIT to ROLLBACK.
-- Exact Auth and application UUIDs plus trusted fixture marker guard the target.
-- All-or-nothing, insert-only; a complete untouched seed is a no-op on rerun.
-- Partial or changed datasets require manual review; never reset or overwrite them.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
SET LOCAL TIME ZONE 'Pacific/Auckland';

DO $seed$
DECLARE
  p uuid;
  c uuid;
  pu uuid;
  cu uuid;
  studio text;
  k integer;
  n integer;
  base_day date := current_date;
  monday date := date_trunc('week', current_date)::date;
  svc uuid;
  bk uuid;
  inv uuid;
  conv uuid;
  names text[];
  prices numeric[];
  durations integer[] := ARRAY[120,60,90];
  amount numeric;
  booking_day date;
  issued date;
  due date;
  booking_states public.booking_status[] := ARRAY['pending','confirmed','completed','cancelled']::public.booking_status[];
  invoice_states public.invoice_status[] := ARRAY['draft','sent','paid','overdue']::public.invoice_status[];
  counts integer[];
  expected integer[] := ARRAY[6,10,2,8,8,8,2,6,2,8,2,2,2,2];
  tbl text;
  tables text[] := ARRAY['services','availability_rules','availability_exceptions','bookings','invoices','invoice_items','payments','galleries','conversations','messages','reviews','website_settings','website_content','photographer_payment_settings'];
  matched integer;
  fixture_ids uuid[];
BEGIN
  -- Serialize seed runs and block concurrent writes to fixture tables.
  PERFORM pg_advisory_xact_lock(612030765);
  LOCK TABLE public.profiles, public.photographer_profiles, public.clients,
    public.services, public.availability_rules, public.availability_exceptions,
    public.bookings, public.invoices, public.invoice_items, public.payments,
    public.galleries, public.conversations, public.messages, public.reviews,
    public.website_settings, public.website_content, public.photographer_payment_settings
    IN SHARE ROW EXCLUSIVE MODE;

  IF (SELECT count(*) FROM auth.users) <> 4
     OR (SELECT count(*) FROM public.profiles) <> 4
     OR (SELECT count(*) FROM public.photographer_profiles) <> 2
     OR (SELECT count(*) FROM public.clients) <> 2 THEN
    RAISE EXCEPTION 'Unexpected identity baseline; seed refused';
  END IF;

  SELECT count(*) INTO matched
  FROM (VALUES
    ('406e9fef-99c7-499f-a31c-a53e05e1865c'::uuid,'lensflow.photographer1@lensflow.com','photographer'),
    ('0d062ade-8b4e-47c0-b388-cf5bed73da68'::uuid,'lensflow.photographer2@lensflow.com','photographer'),
    ('2cb4fcb6-92e6-4ef9-be2f-29556bf70808'::uuid,'lensflow.client1@example.com','client'),
    ('372518b6-6e4b-4444-8ef4-7795edc00fbc'::uuid,'lensflow.client2@example.com','client')
  ) f(id,email,role)
  JOIN auth.users u ON u.id=f.id AND u.email=f.email
  JOIN public.profiles pr ON pr.user_id=f.id AND pr.email=f.email AND pr.role::text=f.role
  WHERE u.email_confirmed_at IS NOT NULL
    AND u.raw_app_meta_data->'lensflow_test_fixture' = 'true'::jsonb;
  IF matched <> 4 THEN RAISE EXCEPTION 'V2 fixture identity check failed'; END IF;

  SELECT count(*) INTO matched
  FROM (VALUES
    ('c1175fd3-31cf-406e-9bf1-ac66d7c2fbcc'::uuid,'406e9fef-99c7-499f-a31c-a53e05e1865c'::uuid,'e4eedc0c-5a41-4200-bce6-0098d453880b'::uuid,'2cb4fcb6-92e6-4ef9-be2f-29556bf70808'::uuid),
    ('14d412f6-f636-4d99-890b-17c039a2fde6'::uuid,'0d062ade-8b4e-47c0-b388-cf5bed73da68'::uuid,'c7d21015-fe9b-49dc-89ed-43a735bfe177'::uuid,'372518b6-6e4b-4444-8ef4-7795edc00fbc'::uuid)
  ) f(pid,puid,cid,cuid)
  JOIN public.photographer_profiles pp ON pp.photographer_id=f.pid AND pp.user_id=f.puid
  JOIN public.clients cl ON cl.client_id=f.cid AND cl.user_id=f.cuid AND cl.photographer_id=f.pid;
  IF matched <> 2 THEN RAISE EXCEPTION 'V2 fixture ownership check failed'; END IF;
  IF EXISTS (SELECT 1 FROM public.photographer_stripe_accounts) THEN
    RAISE EXCEPTION 'Stripe accounts already exist; seed refused';
  END IF;

  counts := ARRAY[]::integer[];
  FOREACH tbl IN ARRAY tables LOOP
    EXECUTE format('SELECT count(*) FROM public.%I',tbl) INTO matched;
    counts := array_append(counts,matched);
  END LOOP;

  -- Repeat execution: check expected deterministic IDs in every fixture table.
  -- No existing rows are updated, even when their content has been edited.
  IF counts = expected THEN
    FOR k IN 1..2 LOOP
      studio := CASE k WHEN 1 THEN 'a' ELSE 'b' END;
      p := CASE k WHEN 1 THEN 'c1175fd3-31cf-406e-9bf1-ac66d7c2fbcc'::uuid ELSE '14d412f6-f636-4d99-890b-17c039a2fde6'::uuid END;
      FOR n IN 1..array_length(tables,1) LOOP
        tbl := tables[n];
        IF tbl = 'photographer_payment_settings' THEN
          SELECT count(*) INTO matched FROM public.photographer_payment_settings WHERE photographer_id=p;
        ELSE
          SELECT array_agg(md5('lensflow-v2-seed-v1:'||studio||':'||tbl||':'||i)::uuid)
            INTO fixture_ids FROM generate_series(1,expected[n]/2) i;
          EXECUTE format('SELECT count(*) FROM public.%I WHERE %I = ANY($1)',tbl,
            CASE tbl WHEN 'services' THEN 'service_id' WHEN 'availability_rules' THEN 'availability_rule_id'
            WHEN 'availability_exceptions' THEN 'exception_id' WHEN 'bookings' THEN 'booking_id'
            WHEN 'invoices' THEN 'invoice_id' WHEN 'invoice_items' THEN 'invoice_item_id'
            WHEN 'payments' THEN 'payment_id' WHEN 'galleries' THEN 'gallery_id'
            WHEN 'conversations' THEN 'conversation_id' WHEN 'messages' THEN 'message_id'
            WHEN 'reviews' THEN 'review_id' WHEN 'website_settings' THEN 'website_id'
            WHEN 'website_content' THEN 'content_id' END) INTO matched USING fixture_ids;
        END IF;
        IF matched <> expected[n]/2 THEN RAISE EXCEPTION 'Existing rows differ from seed IDs in %; no changes made',tbl; END IF;
      END LOOP;
    END LOOP;
    RAISE NOTICE 'Seed IDs already present; no changes made. Existing edits preserved.';
    RETURN;
  ELSIF counts <> array_fill(0,ARRAY[array_length(tables,1)]) THEN
    RAISE EXCEPTION 'Business tables are not empty or seed is incomplete; no changes made';
  END IF;

  FOR k IN 1..2 LOOP
    studio := CASE k WHEN 1 THEN 'a' ELSE 'b' END;
    p := CASE k WHEN 1 THEN 'c1175fd3-31cf-406e-9bf1-ac66d7c2fbcc'::uuid ELSE '14d412f6-f636-4d99-890b-17c039a2fde6'::uuid END;
    c := CASE k WHEN 1 THEN 'e4eedc0c-5a41-4200-bce6-0098d453880b'::uuid ELSE 'c7d21015-fe9b-49dc-89ed-43a735bfe177'::uuid END;
    SELECT user_id INTO STRICT pu FROM public.photographer_profiles WHERE photographer_id=p;
    SELECT user_id INTO STRICT cu FROM public.clients WHERE client_id=c;
    names := CASE k WHEN 1 THEN ARRAY['Wedding photography','Portrait photography','Event photography'] ELSE ARRAY['Family photography','Commercial photography','Product photography'] END;
    prices := CASE k WHEN 1 THEN ARRAY[600,180,300] ELSE ARRAY[350,250,400] END;
    FOR n IN 1..3 LOOP
      INSERT INTO public.services(service_id,photographer_id,name,description,price,duration_minutes,deposit_amount,is_active)
      VALUES(md5('lensflow-v2-seed-v1:'||studio||':services:'||n)::uuid,p,names[n],'Synthetic V2 test service',prices[n],durations[n],0,true);
    END LOOP;
    FOR n IN 1..5 LOOP
      INSERT INTO public.availability_rules(availability_rule_id,photographer_id,day_of_week,start_time,end_time)
      VALUES(md5('lensflow-v2-seed-v1:'||studio||':availability_rules:'||n)::uuid,p,n,time '09:00',time '17:00');
    END LOOP;
    INSERT INTO public.availability_exceptions(exception_id,photographer_id,exception_date,is_available,reason)
    VALUES(md5('lensflow-v2-seed-v1:'||studio||':availability_exceptions:1')::uuid,p,monday+21,false,'Synthetic full-day closure');

    FOR n IN 1..4 LOOP
      svc := md5('lensflow-v2-seed-v1:'||studio||':services:'||((n-1)%3+1))::uuid;
      bk := md5('lensflow-v2-seed-v1:'||studio||':bookings:'||n)::uuid;
      inv := md5('lensflow-v2-seed-v1:'||studio||':invoices:'||n)::uuid;
      amount := prices[(n-1)%3+1];
      booking_day := CASE n WHEN 1 THEN monday+7 WHEN 2 THEN monday+15 WHEN 3 THEN monday-14 ELSE monday-28 END;
      issued := CASE n WHEN 1 THEN base_day WHEN 2 THEN base_day-2 WHEN 3 THEN booking_day WHEN 4 THEN booking_day END;
      due := CASE n WHEN 1 THEN base_day+14 WHEN 2 THEN base_day+12 WHEN 3 THEN booking_day+7 ELSE booking_day+7 END;
      INSERT INTO public.bookings(booking_id,photographer_id,client_id,service_id,booking_date,start_time,end_time,location,notes,status,total_amount)
      VALUES(bk,p,c,svc,booking_day,time '10:00',time '10:00'+make_interval(mins=>durations[(n-1)%3+1]),'Synthetic test location','V2 seed only',booking_states[n],amount);
      -- No tax registration or bank account details are fabricated.
      INSERT INTO public.invoices(invoice_id,photographer_id,client_id,booking_id,invoice_number,issue_date,due_date,subtotal,tax_rate,tax_amount,total_amount,tax_included,status,notes)
      VALUES(inv,p,c,bk,'V2-SEED-'||upper(studio)||'-'||lpad(n::text,3,'0'),issued,due,amount,0,0,amount,false,invoice_states[n],'Synthetic fixture; not a real invoice');
      INSERT INTO public.invoice_items(invoice_item_id,photographer_id,invoice_id,service_id,description,quantity,unit_price,subtotal)
      VALUES(md5('lensflow-v2-seed-v1:'||studio||':invoice_items:'||n)::uuid,p,inv,svc,names[(n-1)%3+1],1,amount,amount);
      IF n=3 THEN
        -- Synthetic manual payment evidence only; all Stripe identifiers remain NULL.
        INSERT INTO public.payments(payment_id,invoice_id,client_id,amount,currency,payment_method,status,paid_at)
        VALUES(md5('lensflow-v2-seed-v1:'||studio||':payments:1')::uuid,inv,c,amount,'NZD','bank_transfer','successful',booking_day::timestamptz);
      END IF;
      IF n<=3 THEN
        INSERT INTO public.galleries(gallery_id,photographer_id,client_id,booking_id,name,description,is_published,allow_downloads)
        VALUES(md5('lensflow-v2-seed-v1:'||studio||':galleries:'||n)::uuid,p,c,bk,
          CASE n WHEN 1 THEN 'V2 Seed - Unpublished' WHEN 2 THEN 'V2 Seed - Published unpaid' ELSE 'V2 Seed - Published paid' END,
          'Synthetic empty gallery; upload test media separately',n>1,n>1);
      END IF;
      IF n=3 THEN
        INSERT INTO public.reviews(review_id,photographer_id,client_id,booking_id,rating,comment,status)
        VALUES(md5('lensflow-v2-seed-v1:'||studio||':reviews:1')::uuid,p,c,bk,5,'Synthetic test review; not a real endorsement','approved');
      END IF;
    END LOOP;
    conv := md5('lensflow-v2-seed-v1:'||studio||':conversations:1')::uuid;
    INSERT INTO public.conversations(conversation_id,photographer_id,client_id) VALUES(conv,p,c);
    FOR n IN 1..4 LOOP
      INSERT INTO public.messages(message_id,conversation_id,sender_id,message,is_read,created_at)
      VALUES(md5('lensflow-v2-seed-v1:'||studio||':messages:'||n)::uuid,conv,CASE WHEN n%2=1 THEN cu ELSE pu END,
        (ARRAY['Synthetic enquiry','Synthetic reply','Synthetic booking question','Synthetic confirmation'])[n],n<4,now()-make_interval(mins=>5-n));
    END LOOP;
    INSERT INTO public.website_settings(website_id,photographer_id,hero_title,hero_description)
    VALUES(md5('lensflow-v2-seed-v1:'||studio||':website_settings:1')::uuid,p,'LensFlow Test Studio '||upper(studio),'Synthetic V2 website');
    INSERT INTO public.website_content(content_id,photographer_id,section,title,content,published)
    VALUES(md5('lensflow-v2-seed-v1:'||studio||':website_content:1')::uuid,p,'about','About our test studio','Synthetic development content',true);
    INSERT INTO public.photographer_payment_settings(photographer_id,default_tax_rate,bank_payment_instructions)
    VALUES(p,0,'Synthetic fixture only. Do not send money.');
  END LOOP;

  counts := ARRAY[]::integer[];
  FOREACH tbl IN ARRAY tables LOOP
    EXECUTE format('SELECT count(*) FROM public.%I',tbl) INTO matched;
    counts := array_append(counts,matched);
  END LOOP;
  IF counts <> expected THEN RAISE EXCEPTION 'Unexpected seed record counts: %',counts; END IF;
  IF EXISTS (
    SELECT 1 FROM public.invoices i LEFT JOIN public.invoice_items it ON it.invoice_id=i.invoice_id
    GROUP BY i.invoice_id,i.subtotal,i.tax_amount,i.total_amount
    HAVING coalesce(sum(it.subtotal),0)<>i.subtotal OR i.subtotal+i.tax_amount<>i.total_amount
  ) THEN RAISE EXCEPTION 'Invoice totals failed verification'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.payments pay JOIN public.invoices i ON i.invoice_id=pay.invoice_id
    WHERE pay.client_id<>i.client_id OR pay.amount<>i.total_amount OR i.status<>'paid'
       OR pay.status<>'successful' OR pay.paid_at IS NULL OR pay.currency<>'NZD'
       OR pay.stripe_payment_id IS NOT NULL OR pay.stripe_account_id IS NOT NULL
       OR pay.stripe_checkout_session_id IS NOT NULL OR pay.stripe_payment_intent_id IS NOT NULL OR pay.stripe_charge_id IS NOT NULL
  ) THEN RAISE EXCEPTION 'Synthetic payment consistency failed'; END IF;
  RAISE NOTICE 'Created 68 synthetic business rows across two studios.';
END
$seed$;

COMMIT;
