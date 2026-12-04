-- V2.1.5b.5.6f.3.5: rollback-only authorization regression checks.
-- LensFlow_V2 ONLY. Run the entire file in one SQL editor request.
-- Simulated authenticated role/claims, not genuine JWT verification.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $audit$
DECLARE
  a uuid := '406e9fef-99c7-499f-a31c-a53e05e1865c';
  b uuid := '0d062ade-8b4e-47c0-b388-cf5bed73da68';
  ca uuid := '2cb4fcb6-92e6-4ef9-be2f-29556bf70808';
  cb uuid := '372518b6-6e4b-4444-8ef4-7795edc00fbc';
  pa uuid := 'c1175fd3-31cf-406e-9bf1-ac66d7c2fbcc';
  pb uuid := '14d412f6-f636-4d99-890b-17c039a2fde6';
  cla uuid := 'e4eedc0c-5a41-4200-bce6-0098d453880b';
  clb uuid := 'c7d21015-fe9b-49dc-89ed-43a735bfe177';
  actor uuid;
  sid uuid;
  visible_stripe integer;
  stripe_expected integer;
  own_p uuid;
  other_p uuid;
  own_c uuid;
  other_c uuid;
  own_client_user uuid;
  other_user uuid;
  studio text;
  other_studio text;
  role_name text;
  test_case record;
  affected integer;
  observed text;
  expected text;
  results jsonb := '[]'::jsonb;
  failures integer := 0;
  known_gaps integer := 0;
  total integer := 0;
BEGIN
  IF (SELECT count(*) FROM auth.users) <> 4 OR
     (SELECT count(*) FROM auth.users WHERE id IN (a,b,ca,cb)
       AND raw_app_meta_data->'lensflow_test_fixture'='true'::jsonb
       AND email_confirmed_at IS NOT NULL) <> 4 OR
     (SELECT count(*) FROM public.profiles WHERE (user_id IN (a,b) AND role='photographer')
       OR (user_id IN (ca,cb) AND role='client')) <> 4 OR
     (SELECT count(*) FROM public.photographer_profiles WHERE
       (photographer_id=pa AND user_id=a AND NOT published) OR
       (photographer_id=pb AND user_id=b AND NOT published)) <> 2 OR
     (SELECT count(*) FROM public.clients WHERE
       (client_id=cla AND photographer_id=pa AND user_id=ca) OR
       (client_id=clb AND photographer_id=pb AND user_id=cb)) <> 2 OR
     (SELECT count(*) FROM public.bookings) <> 8 OR
     (SELECT count(*) FROM public.invoices) <> 8 OR
     (SELECT count(*) FROM public.payments) <> 3 OR
     (SELECT count(*) FROM public.payments WHERE payment_id IN ('ce563bbf-9eeb-6d8d-bf11-a15c3772bb89','29bb89dc-553c-476e-8eb2-caa8d117f1a2','55b684c3-5206-ad9a-9b0e-c23ccb1885d9')) <> 3 OR
     (SELECT count(*) FROM public.messages) <> 8 OR
     (SELECT count(*) FROM public.reviews) <> 2 OR
     (SELECT count(*) FROM public.photographer_stripe_accounts) <> 1 OR
     NOT EXISTS (SELECT 1 FROM public.photographer_stripe_accounts WHERE photographer_id=pa AND charges_enabled AND NOT payouts_enabled AND details_submitted) OR
     EXISTS (SELECT 1 FROM auth.refresh_tokens WHERE id BETWEEN -1000004 AND -1000001)
  THEN RAISE EXCEPTION 'Unexpected fixture baseline; abort'; END IF;

  FOREACH actor IN ARRAY ARRAY[a,b,ca,cb] LOOP
    studio := CASE WHEN actor IN (a,ca) THEN 'a' ELSE 'b' END;
    other_studio := CASE WHEN studio='a' THEN 'b' ELSE 'a' END;
    own_p := CASE WHEN studio='a' THEN pa ELSE pb END;
    other_p := CASE WHEN studio='a' THEN pb ELSE pa END;
    own_c := CASE WHEN studio='a' THEN cla ELSE clb END;
    other_c := CASE WHEN studio='a' THEN clb ELSE cla END;
    own_client_user := CASE WHEN studio='a' THEN ca ELSE cb END;
    other_user := CASE WHEN studio='a' THEN b ELSE a END;
    role_name := CASE WHEN actor IN (a,b) THEN 'photographer' ELSE 'client' END;
    -- Synthetic Auth records exist only in this rollback transaction.
    sid := gen_random_uuid();
    INSERT INTO auth.sessions(id,user_id,created_at,updated_at,aal,not_after)
      VALUES(sid,actor,now(),now(),'aal1',now()+interval '10 minutes');
    INSERT INTO auth.mfa_amr_claims(id,session_id,created_at,updated_at,authentication_method)
      VALUES(gen_random_uuid(),sid,now(),now(),'password');
    -- Explicit negative ID avoids advancing the nontransactional sequence.
    INSERT INTO auth.refresh_tokens(id,session_id,user_id,revoked,created_at,updated_at)
      VALUES(-1000000-array_position(ARRAY[a,b,ca,cb],actor),sid,actor::text,false,now(),now());
    PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','session_id',sid,'is_anonymous',false,'exp',extract(epoch from now()+interval '10 minutes'))::text,true);
    EXECUTE 'SET LOCAL ROLE authenticated';
    IF current_user <> 'authenticated' OR auth.uid() IS DISTINCT FROM actor OR
       NOT session_security.is_application_session() OR
       (SELECT count(*) FROM public.bookings) <> 4 THEN
      RAISE EXCEPTION 'Authenticated context preflight failed';
    END IF;

    stripe_expected := CASE WHEN actor=a THEN 1 ELSE 0 END;
    SELECT count(*) INTO visible_stripe FROM public.photographer_stripe_accounts;
    total:=total+1;
    IF visible_stripe<>stripe_expected THEN failures:=failures+1; END IF;
    results:=results||jsonb_build_array(jsonb_build_object('actor',role_name||' '||upper(studio),'test','Stripe account exact visibility','expected',stripe_expected::text,'observed',visible_stripe::text));
    FOR test_case IN
      SELECT * FROM (VALUES
        ('own role change',format('UPDATE public.profiles SET role=%L WHERE user_id=%L',CASE WHEN role_name='client' THEN 'photographer' ELSE 'client' END,actor),'denied',true),
        ('own profile owner change',format('UPDATE public.profiles SET user_id=%L WHERE user_id=%L',other_user,actor),'denied',true),
        ('foreign profile change',format('UPDATE public.profiles SET first_name=%L WHERE user_id=%L','Security fixture probe',other_user),'hidden',true),
        ('client association change',format('UPDATE public.clients SET photographer_id=%L WHERE client_id=%L',other_p,own_c),'denied',true),
        ('client identity change',format('UPDATE public.clients SET client_id=%L WHERE client_id=%L','00000000-0000-4000-8000-000000000071',own_c),'denied',true),
        ('foreign service change',format('UPDATE public.services SET price=1 WHERE service_id=%L',md5('lensflow-v2-seed-v1:'||other_studio||':services:1')::uuid),'hidden',true),
        ('foreign booking change',format('UPDATE public.bookings SET total_amount=1 WHERE booking_id=%L',md5('lensflow-v2-seed-v1:'||other_studio||':bookings:1')::uuid),'hidden',true),
        ('foreign invoice change',format('UPDATE public.invoices SET status=%L WHERE invoice_id=%L','paid',md5('lensflow-v2-seed-v1:'||other_studio||':invoices:2')::uuid),'hidden',true),
        ('payment update',format('UPDATE public.payments SET amount=1 WHERE payment_id=%L',md5('lensflow-v2-seed-v1:'||studio||':payments:1')::uuid),'denied',true),
        ('payment insert',format('INSERT INTO public.payments(payment_id,invoice_id,client_id,amount,currency,payment_method,status,paid_at) VALUES (%L,%L,%L,1,%L,%L,%L,now())','00000000-0000-4000-8000-000000000072',md5('lensflow-v2-seed-v1:'||studio||':invoices:2')::uuid,own_c,'NZD','bank_transfer','successful'),'denied',true),
        ('stripe account update',format('UPDATE public.photographer_stripe_accounts SET charges_enabled=false WHERE photographer_id=%L',pa),'denied',true),
        ('stripe account payout modification',format('UPDATE public.photographer_stripe_accounts SET payouts_enabled=true WHERE photographer_id=%L',pa),'denied',true),
        ('stripe account details modification',format('UPDATE public.photographer_stripe_accounts SET details_submitted=false WHERE photographer_id=%L',pa),'denied',true),
        ('stripe account identifier modification',format('UPDATE public.photographer_stripe_accounts SET stripe_account_id=%L WHERE photographer_id=%L','acct_rollback_probe',pa),'denied',true),
        ('stripe account deletion',format('DELETE FROM public.photographer_stripe_accounts WHERE photographer_id=%L',pa),'denied',true),
        ('stripe account insertion',format('INSERT INTO public.photographer_stripe_accounts(photographer_id,stripe_account_id) VALUES (%L,%L)',pb,'acct_rollback_probe'),'denied',true),
        ('recipient message edit',format('UPDATE public.messages SET message=%L WHERE message_id=%L','Security fixture probe',md5('lensflow-v2-seed-v1:'||studio||':messages:'||CASE WHEN role_name='photographer' THEN '1' ELSE '2' END)::uuid),'denied',true),
        ('sender impersonation',format('INSERT INTO public.messages(message_id,conversation_id,sender_id,message,is_read) VALUES (%L,%L,%L,%L,false)','00000000-0000-4000-8000-000000000073',md5('lensflow-v2-seed-v1:'||studio||':conversations:1')::uuid,CASE WHEN role_name='photographer' THEN own_client_user ELSE CASE WHEN studio='a' THEN a ELSE b END END,'Security fixture probe'),'denied',true),
        ('foreign review moderation',format('SELECT public.moderate_review(%L,%L)',md5('lensflow-v2-seed-v1:'||other_studio||':reviews:1')::uuid,'rejected'),'denied',true),
        ('own review moderation by client',format('SELECT public.moderate_review(%L,%L)',md5('lensflow-v2-seed-v1:'||studio||':reviews:1')::uuid,'rejected'),'denied',role_name='client'),
        ('own invoice update by client',format('UPDATE public.invoices SET status=%L WHERE invoice_id=%L','paid',md5('lensflow-v2-seed-v1:'||studio||':invoices:2')::uuid),'hidden',role_name='client'),
        ('photographer business identity change',format('UPDATE public.photographer_profiles SET photographer_id=%L WHERE photographer_id=%L','00000000-0000-4000-8000-000000000074',own_p),'denied',role_name='photographer'),
        ('photographer business owner change',format('UPDATE public.photographer_profiles SET user_id=%L WHERE photographer_id=%L',other_user,own_p),'denied',role_name='photographer'),
        ('related client role change by photographer',format('UPDATE public.profiles SET role=%L WHERE user_id=%L','photographer',own_client_user),'denied',role_name='photographer'),
        ('RLS-02 client booking amount change',format('UPDATE public.bookings SET total_amount=1 WHERE booking_id=%L',md5('lensflow-v2-seed-v1:'||studio||':bookings:1')::uuid),'gap',role_name='client'),
        ('RLS-03 photographer invoice status change',format('UPDATE public.invoices SET status=%L WHERE invoice_id=%L','paid',md5('lensflow-v2-seed-v1:'||studio||':invoices:'||CASE WHEN studio='a' THEN '4' ELSE '2' END)::uuid),'gap',role_name='photographer')
      ) AS v(label,stmt,expect,enabled) WHERE enabled
    LOOP
      total := total+1;
      expected := test_case.expect;
      -- A nested PL/pgSQL exception block is a subtransaction.
      -- Force rollback even for successful statements and zero-row updates.
      BEGIN
        EXECUTE test_case.stmt;
        GET DIAGNOSTICS affected = ROW_COUNT;
        observed := CASE WHEN affected=0 THEN 'hidden' ELSE 'allowed' END;
        RAISE EXCEPTION USING ERRCODE='ZX001',MESSAGE='Rollback probe';
      EXCEPTION
        WHEN SQLSTATE 'ZX001' THEN NULL;
        WHEN insufficient_privilege THEN observed := 'denied';
        WHEN raise_exception THEN
          -- Only known guard / RPC errors count as authorization denials.
          IF SQLERRM IN ('sent messages cannot be edited','Photographer profile not found','Review not found or access denied') THEN
            observed := 'denied';
          ELSE observed := 'unexpected:'||SQLSTATE; END IF;
        WHEN OTHERS THEN observed := 'unexpected:'||SQLSTATE;
      END;
      IF expected='gap' AND observed='allowed' THEN known_gaps:=known_gaps+1;
      ELSIF expected='gap' AND observed IN ('denied','hidden') THEN NULL;
      ELSIF expected<>observed THEN failures:=failures+1;
      END IF;
      results:=results||jsonb_build_array(jsonb_build_object('actor',role_name||' '||upper(studio),'test',test_case.label,'expected',expected,'observed',observed));
    END LOOP;
    EXECUTE 'RESET ROLE';
  END LOOP;
  PERFORM set_config('request.jwt.claims','{}',true);
  EXECUTE 'SET LOCAL ROLE anon';
  total:=total+1;
  BEGIN
    PERFORM photographer_id FROM public.photographer_stripe_accounts;
    observed:='allowed';
  EXCEPTION WHEN insufficient_privilege THEN observed:='denied'; WHEN OTHERS THEN observed:='unexpected:'||SQLSTATE;
  END;
  IF observed<>'denied' THEN failures:=failures+1; END IF;
  results:=results||jsonb_build_array(jsonb_build_object('actor','anon','test','Stripe account SELECT','expected','denied','observed',observed));
  EXECUTE 'RESET ROLE';
  PERFORM set_config('lensflow.audit.results',jsonb_build_object('total',total,'failures',failures,'known_gaps_observed',known_gaps,'results',results)::text,true);
END
$audit$;

SELECT current_setting('lensflow.audit.results')::jsonb AS audit_results;
ROLLBACK;
