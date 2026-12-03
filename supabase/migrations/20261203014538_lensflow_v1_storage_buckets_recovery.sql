DO $pre$
BEGIN
 IF (SELECT count(*) FROM pg_tables WHERE schemaname='public' AND rowsecurity)<>24
 OR (SELECT count(*) FROM pg_policies WHERE schemaname='public')<>75
 OR (SELECT count(*) FROM pg_trigger WHERE tgname IN ('guard_profile_identity_13a','guard_client_identity_13a','guard_photographer_identity_13a') AND NOT tgisinternal AND tgenabled='O')<>3
 OR EXISTS (SELECT 1 FROM auth.users)
 OR EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='storage')
 THEN RAISE EXCEPTION 'LensFlow V2 storage recovery precondition failed'; END IF;
END $pre$;
-- LensFlow: create Storage buckets for a NEW disposable database only.
-- WRITE OPERATION: run ONLY in a NEW disposable Supabase project.
-- Never run against original/production LensFlow.
-- Prerequisites: storage.buckets and storage.objects must both be empty.
-- This deliberately does NOT create storage.objects rows, copy files, or grant access.
-- The SQL transaction rolls back if the expected empty state has changed.


DO $new_storage$
BEGIN
  IF EXISTS (SELECT 1 FROM storage.buckets) THEN
    RAISE EXCEPTION 'Safety stop: storage.buckets is not empty. No changes applied.';
  END IF;
  IF EXISTS (SELECT 1 FROM storage.objects) THEN
    RAISE EXCEPTION 'Safety stop: storage.objects is not empty. No changes applied.';
  END IF;
END;
$new_storage$;

INSERT INTO storage.buckets
    (id, name, public, file_size_limit, allowed_mime_types)
VALUES
    ('client-media', 'client-media', false, 524288000,
     ARRAY['image/jpeg','image/png','image/webp','video/mp4','video/quicktime','video/webm']::text[]),
    ('photographer-website-media', 'photographer-website-media', true, 52428800,
     ARRAY['image/jpeg','image/png','image/webp']::text[]),
    ('portfolio-media', 'portfolio-media', true, 26214400,
     ARRAY['image/jpeg','image/png','image/webp']::text[]),
    ('service-media', 'service-media', true, 26214400,
     ARRAY['image/jpeg','image/png','image/webp']::text[]);


-- Next: verify bucket settings, then review and apply 04_storage_policies_FRESH_DATABASE_ONLY.sql.

DO $post$
BEGIN
 IF (SELECT count(*) FROM storage.buckets)<>4
 OR EXISTS (
 WITH expected(id,name,is_public,max_bytes,mime) AS (VALUES
 ('client-media','client-media',false,524288000::bigint,ARRAY['image/jpeg','image/png','image/webp','video/mp4','video/quicktime','video/webm']::text[]),
 ('photographer-website-media','photographer-website-media',true,52428800::bigint,ARRAY['image/jpeg','image/png','image/webp']::text[]),
 ('portfolio-media','portfolio-media',true,26214400::bigint,ARRAY['image/jpeg','image/png','image/webp']::text[]),
 ('service-media','service-media',true,26214400::bigint,ARRAY['image/jpeg','image/png','image/webp']::text[]))
 SELECT 1 FROM expected e LEFT JOIN storage.buckets b ON e.id=b.id
 WHERE b.id IS NULL OR b.name IS DISTINCT FROM e.name OR b.public IS DISTINCT FROM e.is_public OR b.file_size_limit IS DISTINCT FROM e.max_bytes OR b.allowed_mime_types IS DISTINCT FROM e.mime
 )
 OR EXISTS (SELECT 1 FROM storage.objects)
 OR EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='storage')
 THEN RAISE EXCEPTION 'LensFlow bucket recovery postcondition failed'; END IF;
END $post$;