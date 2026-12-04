-- V2.1.5b.5: require an approved password-backed session in addition to existing authorization.
-- Keep public anon reads, ownership policies, bucket configuration and direct media transfers.
-- Explicit table allowlist; fail if the expected RLS baseline is absent.
DO $preflight$
BEGIN
 IF (SELECT count(*) FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p') AND c.relrowsecurity AND c.relname IN ('availability_exceptions', 'availability_rules', 'bookings', 'calendar_integrations', 'clients', 'conversations', 'galleries', 'invoice_items', 'invoices', 'media', 'media_favourites', 'messages', 'notifications', 'payments', 'photographer_payment_settings', 'photographer_profiles', 'photographer_stripe_accounts', 'portfolio_items', 'profiles', 'reviews', 'services', 'website_content', 'website_featured_reviews', 'website_settings')) <> 24 THEN
  RAISE EXCEPTION 'Expected 24 RLS-enabled LensFlow application tables';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='storage' AND c.relname='objects' AND c.relrowsecurity) THEN
  RAISE EXCEPTION 'Storage RLS must be enabled';
 END IF;
END;
$preflight$;

CREATE POLICY require_application_session ON public.availability_exceptions
AS RESTRICTIVE FOR ALL TO authenticated
USING ((SELECT session_security.is_application_session()))
WITH CHECK ((SELECT session_security.is_application_session()));

CREATE POLICY require_application_session ON public.availability_rules
AS RESTRICTIVE FOR ALL TO authenticated
USING ((SELECT session_security.is_application_session()))
WITH CHECK ((SELECT session_security.is_application_session()));

CREATE POLICY require_application_session ON public.bookings
AS RESTRICTIVE FOR ALL TO authenticated
USING ((SELECT session_security.is_application_session()))
WITH CHECK ((SELECT session_security.is_application_session()));

CREATE POLICY require_application_session ON public.calendar_integrations
AS RESTRICTIVE FOR ALL TO authenticated
USING ((SELECT session_security.is_application_session()))
WITH CHECK ((SELECT session_security.is_application_session()));

CREATE POLICY require_application_session ON public.clients
AS RESTRICTIVE FOR ALL TO authenticated
USING ((SELECT session_security.is_application_session()))
WITH CHECK ((SELECT session_security.is_application_session()));

CREATE POLICY require_application_session ON public.conversations
AS RESTRICTIVE FOR ALL TO authenticated
USING ((SELECT session_security.is_application_session()))
WITH CHECK ((SELECT session_security.is_application_session()));

CREATE POLICY require_application_session ON public.galleries
AS RESTRICTIVE FOR ALL TO authenticated
USING ((SELECT session_security.is_application_session()))
WITH CHECK ((SELECT session_security.is_application_session()));

CREATE POLICY require_application_session ON public.invoice_items
AS RESTRICTIVE FOR ALL TO authenticated
USING ((SELECT session_security.is_application_session()))
WITH CHECK ((SELECT session_security.is_application_session()));

CREATE POLICY require_application_session ON public.invoices
AS RESTRICTIVE FOR ALL TO authenticated
USING ((SELECT session_security.is_application_session()))
WITH CHECK ((SELECT session_security.is_application_session()));

CREATE POLICY require_application_session ON public.media
AS RESTRICTIVE FOR ALL TO authenticated
USING ((SELECT session_security.is_application_session()))
WITH CHECK ((SELECT session_security.is_application_session()));

CREATE POLICY require_application_session ON public.media_favourites
AS RESTRICTIVE FOR ALL TO authenticated
USING ((SELECT session_security.is_application_session()))
WITH CHECK ((SELECT session_security.is_application_session()));

CREATE POLICY require_application_session ON public.messages
AS RESTRICTIVE FOR ALL TO authenticated
USING ((SELECT session_security.is_application_session()))
WITH CHECK ((SELECT session_security.is_application_session()));

CREATE POLICY require_application_session ON public.notifications
AS RESTRICTIVE FOR ALL TO authenticated
USING ((SELECT session_security.is_application_session()))
WITH CHECK ((SELECT session_security.is_application_session()));

CREATE POLICY require_application_session ON public.payments
AS RESTRICTIVE FOR ALL TO authenticated
USING ((SELECT session_security.is_application_session()))
WITH CHECK ((SELECT session_security.is_application_session()));

CREATE POLICY require_application_session ON public.photographer_payment_settings
AS RESTRICTIVE FOR ALL TO authenticated
USING ((SELECT session_security.is_application_session()))
WITH CHECK ((SELECT session_security.is_application_session()));

CREATE POLICY require_application_session ON public.photographer_profiles
AS RESTRICTIVE FOR ALL TO authenticated
USING ((SELECT session_security.is_application_session()))
WITH CHECK ((SELECT session_security.is_application_session()));

CREATE POLICY require_application_session ON public.photographer_stripe_accounts
AS RESTRICTIVE FOR ALL TO authenticated
USING ((SELECT session_security.is_application_session()))
WITH CHECK ((SELECT session_security.is_application_session()));

CREATE POLICY require_application_session ON public.portfolio_items
AS RESTRICTIVE FOR ALL TO authenticated
USING ((SELECT session_security.is_application_session()))
WITH CHECK ((SELECT session_security.is_application_session()));

CREATE POLICY require_application_session ON public.profiles
AS RESTRICTIVE FOR ALL TO authenticated
USING ((SELECT session_security.is_application_session()))
WITH CHECK ((SELECT session_security.is_application_session()));

CREATE POLICY require_application_session ON public.reviews
AS RESTRICTIVE FOR ALL TO authenticated
USING ((SELECT session_security.is_application_session()))
WITH CHECK ((SELECT session_security.is_application_session()));

CREATE POLICY require_application_session ON public.services
AS RESTRICTIVE FOR ALL TO authenticated
USING ((SELECT session_security.is_application_session()))
WITH CHECK ((SELECT session_security.is_application_session()));

CREATE POLICY require_application_session ON public.website_content
AS RESTRICTIVE FOR ALL TO authenticated
USING ((SELECT session_security.is_application_session()))
WITH CHECK ((SELECT session_security.is_application_session()));

CREATE POLICY require_application_session ON public.website_featured_reviews
AS RESTRICTIVE FOR ALL TO authenticated
USING ((SELECT session_security.is_application_session()))
WITH CHECK ((SELECT session_security.is_application_session()));

CREATE POLICY require_application_session ON public.website_settings
AS RESTRICTIVE FOR ALL TO authenticated
USING ((SELECT session_security.is_application_session()))
WITH CHECK ((SELECT session_security.is_application_session()));

CREATE POLICY require_application_session ON storage.objects
AS RESTRICTIVE FOR ALL TO authenticated
USING ((SELECT session_security.is_application_session()))
WITH CHECK ((SELECT session_security.is_application_session()));

CREATE OR REPLACE FUNCTION account_provisioning.complete_account()
 RETURNS profiles
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  uid uuid := auth.uid();
  identity_row auth.users%rowtype;
  intent account_provisioning.registration_intents%rowtype;
  result public.profiles%rowtype;
  slug_base text;
begin
    IF session_security.is_application_session() IS DISTINCT FROM TRUE THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'APPLICATION_SESSION_REQUIRED';
    END IF;

  if uid is null then raise exception using errcode='42501',message='Authentication required'; end if;
  -- Lock the Auth row to serialize initial provisioning and email changes.
  select * into identity_row from auth.users where id=uid for update;
  if not found or identity_row.is_anonymous is distinct from false
    or identity_row.deleted_at is not null
    or identity_row.banned_until > now()
    or identity_row.email_confirmed_at is null
    or identity_row.email is null then
    raise exception using errcode='P0001',message='ACCOUNT_VERIFICATION_REQUIRED';
  end if;

  select * into result from public.profiles where user_id=uid for update;
  if found then
    if (result.role='client' and exists(select 1 from public.clients where user_id=uid)
        and not exists(select 1 from public.photographer_profiles where user_id=uid))
      or (result.role='photographer' and exists(select 1 from public.photographer_profiles where user_id=uid)
        and not exists(select 1 from public.clients where user_id=uid)) then
      return result;
    end if;
    raise exception using errcode='P0001',message='ACCOUNT_SETUP_REQUIRED';
  end if;

  select * into intent from account_provisioning.registration_intents where user_id=uid;
  if not found or intent.signup_email is distinct from lower(identity_row.email) then
    raise exception using errcode='P0001',message='ACCOUNT_SETUP_REQUIRED';
  end if;
  if intent.requested_role='client' then
    -- Lock the selected photographer through the transaction, so concurrent
    -- unpublication cannot invalidate the eligibility check before creation.
    perform 1 from public.photographer_profiles pp
      join public.profiles p on p.user_id=pp.user_id
      where pp.photographer_id=intent.photographer_id and pp.published and p.role='photographer'
      for share of pp,p;
    if not found then raise exception using errcode='P0001',message='PHOTOGRAPHER_UNAVAILABLE'; end if;
  end if;

  insert into public.profiles(user_id,role,first_name,last_name,email)
    values(uid,intent.requested_role,intent.first_name,intent.last_name,identity_row.email)
    returning * into result;
  if intent.requested_role='client' then
    insert into public.clients(user_id,photographer_id) values(uid,intent.photographer_id);
  elsif intent.requested_role='photographer' then
    slug_base := trim(both '-' from left(regexp_replace(lower(intent.business_name),'[^a-z0-9]+','-','g'),60));
    insert into public.photographer_profiles(user_id,business_name,slug,email,published)
      values(uid,intent.business_name,coalesce(nullif(slug_base,''),'photographer')||'-'||uid::text,identity_row.email,false);
  else
    raise exception using errcode='P0001',message='ACCOUNT_SETUP_REQUIRED';
  end if;
  -- Successful intent is no longer needed; failure rolls everything back.
  delete from account_provisioning.registration_intents where user_id=uid;
  return result;
end;
$function$;

CREATE OR REPLACE FUNCTION private.current_client_id()
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
    SELECT client_id
    FROM public.clients
    WHERE (SELECT session_security.is_application_session()) AND user_id = (SELECT auth.uid())
    LIMIT 1;
$function$;

CREATE OR REPLACE FUNCTION private.current_photographer_id()
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
    SELECT photographer_id
    FROM public.photographer_profiles
    WHERE (SELECT session_security.is_application_session()) AND user_id = (SELECT auth.uid())
    LIMIT 1;
$function$;

CREATE OR REPLACE FUNCTION private.is_client()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.profiles
        WHERE (SELECT session_security.is_application_session()) AND user_id = (SELECT auth.uid())
          AND role = 'client'
    );
$function$;

CREATE OR REPLACE FUNCTION private.is_photographer()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.profiles
        WHERE (SELECT session_security.is_application_session()) AND user_id = (SELECT auth.uid())
          AND role = 'photographer'
    );
$function$;

CREATE OR REPLACE FUNCTION private.is_published_photographer_13a(p_photographer_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.photographer_profiles AS pp
    WHERE (SELECT session_security.is_application_session()) AND pp.photographer_id = p_photographer_id
      AND pp.published IS TRUE
  );
$function$;

CREATE OR REPLACE FUNCTION private.owns_client(requested_client_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.clients
        WHERE (SELECT session_security.is_application_session()) AND client_id = requested_client_id
          AND user_id = (SELECT auth.uid())
    );
$function$;

CREATE OR REPLACE FUNCTION private.owns_photographer(requested_photographer_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.photographer_profiles
        WHERE (SELECT session_security.is_application_session()) AND photographer_id = requested_photographer_id
          AND user_id = (SELECT auth.uid())
    );
$function$;

CREATE OR REPLACE FUNCTION public.get_booking_busy_times(p_photographer_id uuid, p_date date)
 RETURNS TABLE(start_time time without time zone, end_time time without time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
    IF session_security.is_application_session() IS DISTINCT FROM TRUE THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'APPLICATION_SESSION_REQUIRED';
    END IF;

  IF auth.uid() IS NULL OR p_photographer_id IS NULL OR p_date IS NULL THEN
    RAISE EXCEPTION 'Not authorised to check this schedule' USING ERRCODE = '42501';
  END IF;

  -- Only the photographer or a client linked to that photographer may request
  -- occupied times. SECURITY DEFINER can see all booking rows without changing RLS.
  IF NOT EXISTS (
    SELECT 1 FROM public.photographer_profiles p
    WHERE p.photographer_id = p_photographer_id AND p.user_id = auth.uid()
  ) AND NOT EXISTS (
    SELECT 1 FROM public.clients c
    WHERE c.photographer_id = p_photographer_id AND c.user_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'Not authorised to check this schedule' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT b.start_time, b.end_time
  FROM public.bookings b
  WHERE b.photographer_id = p_photographer_id
    AND b.booking_date = p_date
    AND b.status IN ('pending'::public.booking_status, 'confirmed'::public.booking_status)
  ORDER BY b.start_time;
END;
$function$;

CREATE OR REPLACE FUNCTION public.moderate_review(p_review_id uuid, p_status review_status)
 RETURNS reviews
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
    v_review public.reviews;
    v_photographer_id uuid;
BEGIN
    IF session_security.is_application_session() IS DISTINCT FROM TRUE THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'APPLICATION_SESSION_REQUIRED';
    END IF;

    -- Only moderation outcomes are accepted.
    IF p_status NOT IN (
        'approved'::public.review_status,
        'rejected'::public.review_status
    ) THEN
        RAISE EXCEPTION 'Invalid review moderation status';
    END IF;

    -- Find the photographer belonging to the authenticated user.
    SELECT pp.photographer_id
    INTO v_photographer_id
    FROM public.photographer_profiles pp
    WHERE pp.user_id = (SELECT auth.uid())
    LIMIT 1;

    IF v_photographer_id IS NULL THEN
        RAISE EXCEPTION 'Photographer profile not found';
    END IF;

    -- Update only the moderation status.
    UPDATE public.reviews
    SET status = p_status
    WHERE review_id = p_review_id
      AND photographer_id = v_photographer_id
    RETURNING *
    INTO v_review;

    IF v_review.review_id IS NULL THEN
        RAISE EXCEPTION 'Review not found or access denied';
    END IF;

    RETURN v_review;
END;
$function$;

CREATE OR REPLACE FUNCTION public.update_pending_review(p_review_id uuid, p_rating smallint, p_comment text)
 RETURNS reviews
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
    v_review public.reviews;
    v_client_id uuid;
BEGIN
    IF session_security.is_application_session() IS DISTINCT FROM TRUE THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'APPLICATION_SESSION_REQUIRED';
    END IF;

    -- Validate rating explicitly.
    IF p_rating IS NULL OR p_rating < 1 OR p_rating > 5 THEN
        RAISE EXCEPTION 'Rating must be between 1 and 5';
    END IF;

    -- Identify the currently authenticated client.
    SELECT c.client_id
    INTO v_client_id
    FROM public.clients c
    WHERE c.user_id = (SELECT auth.uid())
    LIMIT 1;

    IF v_client_id IS NULL THEN
        RAISE EXCEPTION 'Client profile not found';
    END IF;

    -- Update only fields that a client is allowed to edit.
    UPDATE public.reviews
    SET
        rating = p_rating,
        comment = NULLIF(BTRIM(p_comment), '')
    WHERE review_id = p_review_id
      AND client_id = v_client_id
      AND status = 'pending'::public.review_status
    RETURNING *
    INTO v_review;

    IF v_review.review_id IS NULL THEN
        RAISE EXCEPTION
            'Review not found, access denied, or review is no longer pending';
    END IF;

    RETURN v_review;
END;
$function$;

