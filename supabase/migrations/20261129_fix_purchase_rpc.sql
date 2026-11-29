-- Fix the purchase RPC used by app/dashboard/purchases/page.tsx.
-- Run this migration in Supabase SQL Editor, then refresh the page.
CREATE OR REPLACE FUNCTION public.create_purchase_with_stock(
  supplier_name_param TEXT,
  product_id_param UUID,
  product_name_param TEXT,
  warehouse_id_param UUID,
  quantity_param NUMERIC,
  unit_cost_param NUMERIC,
  total_cost_param NUMERIC
)
RETURNS public.purchases
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  purchase_row public.purchases;
  owner_id UUID := auth.uid();
BEGIN
  IF owner_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated';
  END IF;
  IF warehouse_id_param IS NULL THEN
    RAISE EXCEPTION 'warehouse is required';
  END IF;
  IF quantity_param IS NULL OR quantity_param <= 0 OR unit_cost_param IS NULL OR unit_cost_param < 0 THEN
    RAISE EXCEPTION 'invalid purchase quantity or cost';
  END IF;

  IF product_id_param IS NOT NULL THEN
    INSERT INTO public.product_warehouse_stock (product_id, warehouse_id, quantity, avg_cost, user_id)
    VALUES (product_id_param, warehouse_id_param, quantity_param, unit_cost_param, owner_id)
    ON CONFLICT (product_id, warehouse_id)
    DO UPDATE SET
      quantity = public.product_warehouse_stock.quantity + EXCLUDED.quantity,
      avg_cost = CASE
        WHEN public.product_warehouse_stock.quantity + EXCLUDED.quantity = 0 THEN EXCLUDED.avg_cost
        ELSE ((public.product_warehouse_stock.quantity * public.product_warehouse_stock.avg_cost) + (EXCLUDED.quantity * EXCLUDED.avg_cost)) /
          (public.product_warehouse_stock.quantity + EXCLUDED.quantity)
      END;

    UPDATE public.products
    SET cost_price = unit_cost_param,
        buy_price = unit_cost_param,
        quantity = COALESCE((
          SELECT SUM(stock.quantity)
          FROM public.product_warehouse_stock AS stock
          WHERE stock.product_id = product_id_param
        ), 0)
    WHERE id = product_id_param;
  END IF;

  INSERT INTO public.purchases (
    supplier_name, product_id, product_name, warehouse_id,
    quantity, unit_cost, total_cost, user_id
  )
  VALUES (
    supplier_name_param, product_id_param, product_name_param, warehouse_id_param,
    quantity_param, unit_cost_param, total_cost_param, owner_id
  )
  RETURNING * INTO purchase_row;

  RETURN purchase_row;
END;
$$;

GRANT EXECUTE ON FUNCTION public.create_purchase_with_stock(TEXT, UUID, TEXT, UUID, NUMERIC, NUMERIC, NUMERIC) TO authenticated;
NOTIFY pgrst, 'reload schema';
