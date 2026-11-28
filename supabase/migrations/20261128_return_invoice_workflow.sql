-- Complete return workflow. Safe to apply after 20261128_return_invoice.sql.
ALTER TABLE IF EXISTS public.invoices
  ADD COLUMN IF NOT EXISTS return_reason TEXT,
  ADD COLUMN IF NOT EXISTS return_note TEXT,
  ADD COLUMN IF NOT EXISTS returned_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS stock_restored BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS return_previous_debt NUMERIC(19,4) NOT NULL DEFAULT 0;

CREATE OR REPLACE FUNCTION public.return_invoice(
  invoice_id_param UUID,
  return_reason_param TEXT DEFAULT 'غير محدد',
  return_note_param TEXT DEFAULT NULL,
  restore_stock_param BOOLEAN DEFAULT TRUE
)
RETURNS public.invoices
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  owner_id UUID := auth.uid();
  invoice_row public.invoices;
  item_row RECORD;
  previous_debt NUMERIC(19,4);
  changed INTEGER;
BEGIN
  IF owner_id IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;

  SELECT * INTO invoice_row
  FROM public.invoices
  WHERE id = invoice_id_param AND deleted_at IS NULL AND user_id = owner_id
  FOR UPDATE;

  IF NOT FOUND THEN RAISE EXCEPTION 'invoice not found'; END IF;
  IF COALESCE(invoice_row.status, 'paid') = 'returned' THEN RAISE EXCEPTION 'invoice already returned'; END IF;
  IF restore_stock_param AND invoice_row.warehouse_id IS NULL THEN RAISE EXCEPTION 'invoice warehouse is missing'; END IF;

  IF NOT COALESCE(restore_stock_param, TRUE) AND COALESCE(return_reason_param, '') <> 'تلف / خطأ بالمنتج' THEN
    RAISE EXCEPTION 'stock may only be left unrestored for damaged or incorrect products';
  END IF;

  previous_debt := COALESCE(invoice_row.remaining_debt, 0);

  IF restore_stock_param THEN
    FOR item_row IN
      SELECT product_id, quantity
      FROM public.invoice_items
      WHERE invoice_id = invoice_row.id
    LOOP
      INSERT INTO public.product_warehouse_stock (product_id, warehouse_id, quantity, user_id)
      VALUES (item_row.product_id, invoice_row.warehouse_id, item_row.quantity, owner_id)
      ON CONFLICT (product_id, warehouse_id)
      DO UPDATE SET quantity = public.product_warehouse_stock.quantity + EXCLUDED.quantity;

      UPDATE public.products
      SET quantity = COALESCE((
        SELECT SUM(quantity) FROM public.product_warehouse_stock WHERE product_id = item_row.product_id
      ), 0)
      WHERE id = item_row.product_id;
    END LOOP;
  END IF;

  UPDATE public.invoices
  SET status = 'returned',
      remaining_debt = 0,
      return_previous_debt = previous_debt,
      return_reason = NULLIF(trim(return_reason_param), ''),
      return_note = NULLIF(trim(return_note_param), ''),
      returned_at = NOW(),
      stock_restored = restore_stock_param
  WHERE id = invoice_row.id AND status IS DISTINCT FROM 'returned';
  GET DIAGNOSTICS changed = ROW_COUNT;
  IF changed <> 1 THEN RAISE EXCEPTION 'invoice already returned'; END IF;

  IF invoice_row.customer_id IS NOT NULL AND previous_debt <> 0 THEN
    UPDATE public.customers
    SET balance = COALESCE(balance, 0) - previous_debt
    WHERE id = invoice_row.customer_id;
  END IF;

  SELECT * INTO invoice_row FROM public.invoices WHERE id = invoice_id_param;
  RETURN invoice_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.undo_return(invoice_id_param UUID)
RETURNS public.invoices
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  owner_id UUID := auth.uid();
  invoice_row public.invoices;
  item_row RECORD;
  changed INTEGER;
BEGIN
  IF owner_id IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;

  SELECT * INTO invoice_row
  FROM public.invoices
  WHERE id = invoice_id_param AND deleted_at IS NULL AND user_id = owner_id
  FOR UPDATE;

  IF NOT FOUND THEN RAISE EXCEPTION 'invoice not found'; END IF;
  IF COALESCE(invoice_row.status, 'paid') <> 'returned' THEN RAISE EXCEPTION 'invoice is not returned'; END IF;

  IF COALESCE(invoice_row.stock_restored, FALSE) THEN
    FOR item_row IN
      SELECT product_id, quantity
      FROM public.invoice_items
      WHERE invoice_id = invoice_row.id
    LOOP
      UPDATE public.product_warehouse_stock
      SET quantity = quantity - item_row.quantity
      WHERE product_id = item_row.product_id
        AND warehouse_id = invoice_row.warehouse_id
        AND user_id = owner_id
        AND quantity >= item_row.quantity;
      IF NOT FOUND THEN RAISE EXCEPTION 'insufficient stock to undo return for product %', item_row.product_id; END IF;

      UPDATE public.products
      SET quantity = COALESCE((
        SELECT SUM(quantity) FROM public.product_warehouse_stock WHERE product_id = item_row.product_id
      ), 0)
      WHERE id = item_row.product_id;
    END LOOP;
  END IF;

  UPDATE public.invoices
  SET status = 'completed',
      remaining_debt = COALESCE(return_previous_debt, 0),
      return_previous_debt = 0,
      return_reason = NULL,
      return_note = NULL,
      returned_at = NULL,
      stock_restored = FALSE
  WHERE id = invoice_row.id AND status = 'returned';
  GET DIAGNOSTICS changed = ROW_COUNT;
  IF changed <> 1 THEN RAISE EXCEPTION 'invoice is not returned'; END IF;

  IF invoice_row.customer_id IS NOT NULL AND COALESCE(invoice_row.return_previous_debt, 0) <> 0 THEN
    UPDATE public.customers
    SET balance = COALESCE(balance, 0) + invoice_row.return_previous_debt
    WHERE id = invoice_row.customer_id;
  END IF;

  SELECT * INTO invoice_row FROM public.invoices WHERE id = invoice_id_param;
  RETURN invoice_row;
END;
$$;

GRANT EXECUTE ON FUNCTION public.return_invoice(UUID, TEXT, TEXT, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.undo_return(UUID) TO authenticated;

-- Keep the legacy profit RPC consistent when it reads sales_invoices.
CREATE OR REPLACE FUNCTION public.get_profit_report(start_date TEXT, end_date TEXT)
RETURNS TABLE (invoice_number VARCHAR, sales NUMERIC, cost NUMERIC)
LANGUAGE SQL STABLE AS $$
  SELECT s.invoice_number, s.total_amount::NUMERIC, 0::NUMERIC
  FROM public.sales_invoices AS s
  WHERE s.created_at >= start_date::timestamptz
    AND s.created_at <= end_date::timestamptz
    AND COALESCE(s.status, 'paid') <> 'returned';
$$;

NOTIFY pgrst, 'reload schema';
