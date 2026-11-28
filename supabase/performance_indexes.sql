-- Cashly ERP performance indexes.
-- Run after the base schema and tenant-isolation migrations.

CREATE INDEX IF NOT EXISTS invoices_created_at_idx
  ON public.invoices (created_at DESC);
CREATE INDEX IF NOT EXISTS invoices_deleted_at_created_at_idx
  ON public.invoices (deleted_at, created_at DESC);
CREATE INDEX IF NOT EXISTS invoices_customer_id_created_at_idx
  ON public.invoices (customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS invoice_items_invoice_id_idx
  ON public.invoice_items (invoice_id);
CREATE INDEX IF NOT EXISTS invoice_items_product_id_idx
  ON public.invoice_items (product_id);
CREATE INDEX IF NOT EXISTS products_created_at_idx
  ON public.products (created_at DESC);
CREATE INDEX IF NOT EXISTS products_name_idx
  ON public.products (name);
CREATE INDEX IF NOT EXISTS products_category_name_idx
  ON public.products (category, name);
CREATE INDEX IF NOT EXISTS customers_created_at_idx
  ON public.customers (created_at DESC);
CREATE INDEX IF NOT EXISTS customers_name_idx
  ON public.customers (name);
CREATE INDEX IF NOT EXISTS purchases_created_at_idx
  ON public.purchases (created_at DESC);
CREATE INDEX IF NOT EXISTS purchases_product_id_created_at_idx
  ON public.purchases (product_id, created_at DESC);
CREATE INDEX IF NOT EXISTS expenses_created_at_idx
  ON public.expenses (created_at DESC);
CREATE INDEX IF NOT EXISTS product_warehouse_stock_warehouse_product_idx
  ON public.product_warehouse_stock (warehouse_id, product_id);
CREATE INDEX IF NOT EXISTS product_warehouse_stock_product_warehouse_idx
  ON public.product_warehouse_stock (product_id, warehouse_id);
CREATE INDEX IF NOT EXISTS warehouses_created_at_idx
  ON public.warehouses (created_at DESC);

ANALYZE;
