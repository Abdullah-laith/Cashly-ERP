-- Optional product images.
-- The browser re-encodes every picture to a small WebP (drops EXIF/GPS, blocks SVG/HTML),
-- uploads it to product-images/<organization_id>/<uuid>.webp, and stores only that path.
-- The row can never point at an outside URL or another store's folder.

ALTER TABLE public.products ADD COLUMN IF NOT EXISTS image_path text;
ALTER TABLE public.products DROP CONSTRAINT IF EXISTS products_image_path_own_folder;
ALTER TABLE public.products ADD CONSTRAINT products_image_path_own_folder CHECK (
  image_path IS NULL
  OR image_path ~ ('^' || COALESCE(organization_id::text, 'no-org') || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.webp$'));
GRANT SELECT (image_path) ON public.products TO authenticated;

-- Same view, new column at the end (existing columns and options unchanged).
CREATE OR REPLACE VIEW public.products_costed WITH (security_invoker = true, security_barrier = true) AS
 SELECT id, name, sku, category, product_buy_price(id) AS buy_price, sell_price, quantity, min_quantity,
    created_at, organization_id, product_cost_price(id) AS cost_price, code, min_stock_level, wholesale_price,
    user_id, deleted_at, deleted_by, supplier_id, supplier_name, min_stock, notes, unit, image_path
   FROM products t;

-- Public read like company-logos (the POS shows them without signed URLs); names are random UUIDs.
-- Only WebP, max 1 MB: the API rejects anything else even if the client is bypassed.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('product-images', 'product-images', true, 1048576, ARRAY['image/webp'])
ON CONFLICT (id) DO UPDATE SET public = true, file_size_limit = 1048576, allowed_mime_types = ARRAY['image/webp'];

DROP POLICY IF EXISTS "product images org read" ON storage.objects;
DROP POLICY IF EXISTS "product images inventory upload" ON storage.objects;
DROP POLICY IF EXISTS "product images inventory delete" ON storage.objects;

-- Listing/removing stays inside the user's own store folder.
CREATE POLICY "product images org read" ON storage.objects FOR SELECT TO authenticated USING (
  bucket_id = 'product-images' AND (storage.foldername(name))[1] = public.get_my_org_id()::text);

CREATE POLICY "product images inventory upload" ON storage.objects FOR INSERT TO authenticated WITH CHECK (
  bucket_id = 'product-images'
  AND (storage.foldername(name))[1] = public.get_my_org_id()::text
  AND name ~ '^[0-9a-f-]{36}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.webp$'
  AND public.is_my_account_active() AND public.has_staff_permission('manage_inventory'));

CREATE POLICY "product images inventory delete" ON storage.objects FOR DELETE TO authenticated USING (
  bucket_id = 'product-images'
  AND (storage.foldername(name))[1] = public.get_my_org_id()::text
  AND public.is_my_account_active() AND public.has_staff_permission('manage_inventory'));
-- No UPDATE policy: every upload is a new file, so an existing image can't be overwritten.
