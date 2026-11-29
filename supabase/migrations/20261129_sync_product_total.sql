-- Ensure the product total RPC exists for inventory edits, purchases, sales, and transfers.
-- This migration is safe to run repeatedly and matches every client/RPC call site.
CREATE OR REPLACE FUNCTION public.sync_product_total(product_id_param UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  UPDATE public.products
  SET quantity = COALESCE((
    SELECT SUM(stock.quantity)
    FROM public.product_warehouse_stock AS stock
    WHERE stock.product_id = product_id_param
  ), 0)
  WHERE id = product_id_param;
END;
$$;

GRANT EXECUTE ON FUNCTION public.sync_product_total(UUID) TO authenticated;
NOTIFY pgrst, 'reload schema';
