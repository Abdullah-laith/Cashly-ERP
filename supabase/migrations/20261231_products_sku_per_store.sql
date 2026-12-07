-- The barcode was unique across every store, so a second store could not save a common barcode,
-- and a product in the trash kept blocking its barcode. Make it unique per store among active products.
-- Checked before applying: no store has two active products with the same sku.
alter table public.products drop constraint if exists products_sku_key;
create unique index if not exists products_org_sku_key on public.products (organization_id, sku)
  where deleted_at is null and sku is not null;
