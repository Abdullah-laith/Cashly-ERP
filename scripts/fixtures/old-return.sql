-- Old return function kept only as the starting point of store-controls-test.mjs. Never run it on a real database.
CREATE OR REPLACE FUNCTION public.return_invoice_atomic(p_invoice_id UUID, p_reason TEXT, p_restore_stock BOOLEAN)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  owner_id UUID := auth.uid(); org_id UUID := NULLIF(auth.jwt() ->> 'organization_id', '')::UUID;
  invoice_row public.invoices; item_row RECORD; previous_debt NUMERIC;
BEGIN
  IF owner_id IS NULL THEN RAISE EXCEPTION 'يجب تسجيل الدخول أولاً'; END IF;
  SELECT i.* INTO invoice_row FROM public.invoices i WHERE i.id = p_invoice_id AND i.deleted_at IS NULL
    AND ((org_id IS NOT NULL AND i.organization_id = org_id) OR (i.organization_id IS NULL AND i.user_id = owner_id)) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'الفاتورة غير موجودة أو لا تملك صلاحية الوصول إليها'; END IF;
  IF invoice_row.status = 'returned' THEN RAISE EXCEPTION 'الفاتورة مرتجعة مسبقاً'; END IF;
  IF p_restore_stock AND invoice_row.warehouse_id IS NULL THEN RAISE EXCEPTION 'مخزن الفاتورة غير موجود'; END IF;
  previous_debt := COALESCE(invoice_row.remaining_debt, 0);
  IF p_restore_stock THEN
    FOR item_row IN SELECT product_id, quantity FROM public.invoice_items WHERE invoice_id = invoice_row.id LOOP
      INSERT INTO public.product_warehouse_stock (product_id, warehouse_id, quantity, user_id, organization_id)
      VALUES (item_row.product_id, invoice_row.warehouse_id, item_row.quantity, owner_id, org_id)
      ON CONFLICT (product_id, warehouse_id) DO UPDATE SET quantity = public.product_warehouse_stock.quantity + EXCLUDED.quantity;
      UPDATE public.products p SET quantity = COALESCE((SELECT SUM(s.quantity) FROM public.product_warehouse_stock s WHERE s.product_id = p.id), 0) WHERE p.id = item_row.product_id;
    END LOOP;
  END IF;
  UPDATE public.invoices SET status = 'returned', remaining_debt = 0, return_previous_debt = previous_debt,
    return_reason = NULLIF(trim(p_reason), ''), returned_at = NOW(), stock_restored = COALESCE(p_restore_stock, FALSE)
  WHERE id = invoice_row.id;
  IF invoice_row.customer_id IS NOT NULL AND previous_debt <> 0 THEN UPDATE public.customers SET balance = COALESCE(balance, 0) - previous_debt WHERE id = invoice_row.customer_id; END IF;
  IF invoice_row.payment_type IN ('cash', 'نقدي') AND invoice_row.treasury_id IS NOT NULL THEN UPDATE public.treasuries SET balance = COALESCE(balance, 0) - invoice_row.total_amount WHERE id = invoice_row.treasury_id; END IF;
  SELECT * INTO invoice_row FROM public.invoices WHERE id = p_invoice_id;
  RETURN to_jsonb(invoice_row);
END;
$$;

