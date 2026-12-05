-- Cashly: company-logos storage hardening (security audit item #11). Safe to re-run.
-- Before: any signed-in user could upload, overwrite or replace ANY file in the bucket (other stores' logos,
-- which print on their invoices), with any type and size; the checks lived only in the browser.
-- After: each user writes only inside their own folder "<auth.uid()>/..." (the path both upload screens
-- already use), and the bucket itself only accepts PNG / JPEG / WebP up to 5 MB.

UPDATE storage.buckets
SET public = TRUE,
    file_size_limit = 5 * 1024 * 1024,
    allowed_mime_types = ARRAY['image/png', 'image/jpeg', 'image/webp']
WHERE id = 'company-logos';

DROP POLICY IF EXISTS "company logos authenticated read" ON storage.objects;
DROP POLICY IF EXISTS "company logos authenticated upload" ON storage.objects;
DROP POLICY IF EXISTS "company logos authenticated update" ON storage.objects;
DROP POLICY IF EXISTS "company logos own delete" ON storage.objects;

-- Read stays open (the bucket is public anyway; upsert also needs SELECT).
CREATE POLICY "company logos authenticated read"
  ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'company-logos');
CREATE POLICY "company logos authenticated upload"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'company-logos' AND (storage.foldername(name))[1] = auth.uid()::text);
CREATE POLICY "company logos authenticated update"
  ON storage.objects FOR UPDATE TO authenticated
  USING (bucket_id = 'company-logos' AND (storage.foldername(name))[1] = auth.uid()::text)
  WITH CHECK (bucket_id = 'company-logos' AND (storage.foldername(name))[1] = auth.uid()::text);
CREATE POLICY "company logos own delete"
  ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'company-logos' AND (storage.foldername(name))[1] = auth.uid()::text);

-- Self-check:
--   SELECT file_size_limit, allowed_mime_types FROM storage.buckets WHERE id = 'company-logos';
--   SELECT policyname, cmd FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects';
--   -> also delete any extra company-logos policy created by hand in the dashboard; policies are OR-ed,
--      so one permissive leftover re-opens the bucket.
