-- LensFlow V2
-- V2.1.5b.5.6e.5 — PS.01 portfolio Storage remediation
--
-- Restore authenticated photographer SELECT access to
-- owned portfolio objects.
--
-- Existing restrictive application session enforcement
-- remains unchanged.
--
-- Validated using 8 rollback-only SQL assertions.

CREATE POLICY "Photographers can view their portfolio media"
ON storage.objects
AS PERMISSIVE
FOR SELECT
TO authenticated
USING (
    bucket_id = 'portfolio-media'
    AND array_length(storage.foldername(name), 1) >= 2
    AND EXISTS (
        SELECT 1
        FROM public.photographer_profiles pp
        WHERE pp.photographer_id::text =
            (storage.foldername(objects.name))[1]
        AND pp.user_id = (SELECT auth.uid())
    )
);
