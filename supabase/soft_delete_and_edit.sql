-- Cashly: soft delete, invoice undo/edit, and tenant-safe trash support.
-- Run after the existing Cashly schema/migrations. Safe to run repeatedly.

ALTER TABLE IF EXISTS public.invoices
  ADD COLUMN IF NOT EXISTS organization_id UUID,
  ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS deleted_by UUID DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'completed',
  ADD COLUMN IF NOT EXISTS return_previous_debt NUMERIC(19,4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS customer_id UUID,
  ADD COLUMN IF NOT EXISTS customer_name TEXT,
  ADD COLUMN IF NOT EXISTS customer_phone TEXT,
  ADD COLUMN IF NOT EXISTS customer_type TEXT,
  ADD COLUMN IF NOT EXISTS subtotal_amount NUMERIC(19,4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS discount_amount NUMERIC(19,4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS discount_mode TEXT NOT NULL DEFAULT 'amount',
  ADD COLUMN IF NOT EXISTS shipping_amount NUMERIC(19,4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_amount NUMERIC(19,4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS payment_type TEXT NOT NULL DEFAULT 'cash',
  ADD COLUMN IF NOT EXISTS remaining_debt NUMERIC(19,4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS warehouse_id UUID REFERENCES public.warehouses(id),
  ADD COLUMN IF NOT EXISTS treasury_id UUID REFERENCES public.treasuries(id),
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS notes TEXT;
ALTER TABLE IF EXISTS public.products
  ADD COLUMN IF NOT EXISTS organization_id UUID,
  ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS name TEXT,
  ADD COLUMN IF NOT EXISTS quantity NUMERIC(15,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS deleted_by UUID DEFAULT NULL;
ALTER TABLE IF EXISTS public.customers
  ADD COLUMN IF NOT EXISTS organization_id UUID,
  ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS name TEXT,
  ADD COLUMN IF NOT EXISTS balance NUMERIC(19,4) DEFAULT 0;
ALTER TABLE IF EXISTS public.purchases
  ADD COLUMN IF NOT EXISTS organization_id UUID,
  ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS deleted_by UUID DEFAULT NULL;
ALTER TABLE IF EXISTS public.suppliers
  ADD COLUMN IF NOT EXISTS organization_id UUID,
  ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS name TEXT,
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS deleted_by UUID DEFAULT NULL;
ALTER TABLE IF EXISTS public.product_warehouse_stock
  ADD COLUMN IF NOT EXISTS product_id UUID,
  ADD COLUMN IF NOT EXISTS warehouse_id UUID,
  ADD COLUMN IF NOT EXISTS quantity NUMERIC(15,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS organization_id UUID,
  ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE IF EXISTS public.treasuries
  ADD COLUMN IF NOT EXISTS balance NUMERIC(19,4) DEFAULT 0;
ALTER TABLE IF EXISTS public.invoice_items
  ADD COLUMN IF NOT EXISTS invoice_id UUID,
  ADD COLUMN IF NOT EXISTS product_id UUID,
  ADD COLUMN IF NOT EXISTS quantity NUMERIC(15,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS price NUMERIC(19,4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cost_price NUMERIC(19,4) NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS invoices_active_idx ON public.invoices (organization_id, created_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS products_active_idx ON public.products (organization_id, name) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS customers_active_idx ON public.customers (organization_id, name) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS purchases_active_idx ON public.purchases (organization_id, created_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS suppliers_active_idx ON public.suppliers (organization_id, name) WHERE deleted_at IS NULL;

CREATE OR REPLACE FUNCTION public.cashly_tenant_match(row_org UUID, row_user UUID, requested_org UUID, requested_user UUID)
RETURNS BOOLEAN LANGUAGE SQL IMMUTABLE AS $$
  SELECT (requested_org IS NOT NULL AND row_org = requested_org)
      OR (row_org IS NULL AND row_user = requested_user)
      OR (requested_org IS NULL AND row_org IS NULL AND row_user = requested_user);
$$;

CREATE OR REPLACE FUNCTION public.soft_delete_invoice_atomic(p_invoice_id UUID)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  uid UUID := auth.uid(); org UUID := NULLIF(auth.jwt() ->> 'organization_id', '')::UUID;
  inv public.invoices; item RECORD; previous_debt NUMERIC := 0;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'يجب تسجيل الدخول أولاً'; END IF;
  SELECT * INTO inv FROM public.invoices WHERE id = p_invoice_id AND deleted_at IS NULL
    AND cashly_tenant_match(organization_id, user_id, org, uid) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'الفاتورة غير موجودة أو محذوفة مسبقاً'; END IF;
  previous_debt := COALESCE(inv.remaining_debt, 0);
  IF COALESCE(inv.status, 'completed') <> 'returned' THEN
    IF inv.warehouse_id IS NULL THEN RAISE EXCEPTION 'مخزن الفاتورة غير موجود'; END IF;
    FOR item IN SELECT product_id, quantity FROM public.invoice_items WHERE invoice_id = inv.id LOOP
      INSERT INTO public.product_warehouse_stock (product_id, warehouse_id, quantity, user_id, organization_id)
      VALUES (item.product_id, inv.warehouse_id, item.quantity, uid, org)
      ON CONFLICT (product_id, warehouse_id) DO UPDATE SET quantity = public.product_warehouse_stock.quantity + EXCLUDED.quantity;
      PERFORM public.sync_product_total(item.product_id);
    END LOOP;
    IF inv.customer_id IS NOT NULL AND previous_debt <> 0 THEN UPDATE public.customers SET balance = COALESCE(balance, 0) - previous_debt WHERE id = inv.customer_id; END IF;
    IF COALESCE(inv.payment_type, 'cash') IN ('cash', 'نقدي') AND inv.treasury_id IS NOT NULL THEN UPDATE public.treasuries SET balance = COALESCE(balance, 0) - COALESCE(inv.total_amount, 0) WHERE id = inv.treasury_id; END IF;
  END IF;
  UPDATE public.invoices SET deleted_at = NOW(), deleted_by = uid WHERE id = inv.id;
  RETURN (SELECT to_jsonb(i) FROM public.invoices i WHERE i.id = inv.id);
END;
$$;

CREATE OR REPLACE FUNCTION public.restore_invoice_atomic(p_invoice_id UUID)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  uid UUID := auth.uid(); org UUID := NULLIF(auth.jwt() ->> 'organization_id', '')::UUID;
  inv public.invoices; item RECORD; available NUMERIC;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'يجب تسجيل الدخول أولاً'; END IF;
  SELECT * INTO inv FROM public.invoices WHERE id = p_invoice_id AND deleted_at IS NOT NULL
    AND cashly_tenant_match(organization_id, user_id, org, uid) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'الفاتورة المحذوفة غير موجودة'; END IF;
  IF COALESCE(inv.status, 'completed') <> 'returned' THEN
    FOR item IN SELECT product_id, quantity FROM public.invoice_items WHERE invoice_id = inv.id LOOP
      SELECT COALESCE(quantity, 0) INTO available FROM public.product_warehouse_stock WHERE product_id = item.product_id AND warehouse_id = inv.warehouse_id FOR UPDATE;
      IF available < item.quantity THEN RAISE EXCEPTION 'الكمية غير متوفرة لاستعادة الفاتورة'; END IF;
      UPDATE public.product_warehouse_stock SET quantity = quantity - item.quantity WHERE product_id = item.product_id AND warehouse_id = inv.warehouse_id;
      PERFORM public.sync_product_total(item.product_id);
    END LOOP;
    IF inv.customer_id IS NOT NULL AND COALESCE(inv.remaining_debt, 0) <> 0 THEN UPDATE public.customers SET balance = COALESCE(balance, 0) + inv.remaining_debt WHERE id = inv.customer_id; END IF;
    IF COALESCE(inv.payment_type, 'cash') IN ('cash', 'نقدي') AND inv.treasury_id IS NOT NULL THEN UPDATE public.treasuries SET balance = COALESCE(balance, 0) + COALESCE(inv.total_amount, 0) WHERE id = inv.treasury_id; END IF;
  END IF;
  UPDATE public.invoices SET deleted_at = NULL, deleted_by = NULL WHERE id = inv.id;
  RETURN (SELECT to_jsonb(i) FROM public.invoices i WHERE i.id = inv.id);
END;
$$;

CREATE OR REPLACE FUNCTION public.edit_invoice_atomic(p_invoice_id UUID, p_payload JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  uid UUID := auth.uid(); org UUID := NULLIF(auth.jwt() ->> 'organization_id', '')::UUID;
  inv public.invoices; item JSONB; old_item RECORD; new_qty NUMERIC; delta NUMERIC; new_items JSONB := COALESCE(p_payload -> 'items', '[]'::JSONB);
  new_subtotal NUMERIC := COALESCE((p_payload ->> 'subtotal_amount')::NUMERIC, 0); new_discount NUMERIC := COALESCE((p_payload ->> 'discount_amount')::NUMERIC, 0); new_shipping NUMERIC := COALESCE((p_payload ->> 'shipping_amount')::NUMERIC, 0); new_total NUMERIC;
  old_debt NUMERIC; new_debt NUMERIC;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'يجب تسجيل الدخول أولاً'; END IF;
  SELECT * INTO inv FROM public.invoices WHERE id = p_invoice_id AND deleted_at IS NULL AND COALESCE(status, 'completed') <> 'returned' AND cashly_tenant_match(organization_id, user_id, org, uid) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'الفاتورة غير موجودة أو مرتجعة أو محذوفة'; END IF;
  IF jsonb_array_length(new_items) = 0 THEN RAISE EXCEPTION 'يجب أن تحتوي الفاتورة على صنف واحد على الأقل'; END IF;
  FOR old_item IN SELECT product_id, quantity FROM public.invoice_items WHERE invoice_id = inv.id LOOP
    SELECT COALESCE((SELECT (x ->> 'quantity')::NUMERIC FROM jsonb_array_elements(new_items) x WHERE (x ->> 'product_id')::UUID = old_item.product_id), 0) INTO new_qty;
    delta := new_qty - old_item.quantity;
    IF delta > 0 THEN
      UPDATE public.product_warehouse_stock SET quantity = quantity - delta WHERE product_id = old_item.product_id AND warehouse_id = inv.warehouse_id AND quantity >= delta;
      IF NOT FOUND THEN RAISE EXCEPTION 'الكمية غير متوفرة لتعديل الفاتورة'; END IF;
    ELSIF delta < 0 THEN
      INSERT INTO public.product_warehouse_stock(product_id, warehouse_id, quantity, user_id, organization_id) VALUES(old_item.product_id, inv.warehouse_id, -delta, uid, org) ON CONFLICT(product_id, warehouse_id) DO UPDATE SET quantity = public.product_warehouse_stock.quantity - delta;
    END IF;
    PERFORM public.sync_product_total(old_item.product_id);
  END LOOP;
  FOR item IN SELECT value FROM jsonb_array_elements(new_items) LOOP
    IF (item ->> 'quantity')::NUMERIC <= 0 THEN RAISE EXCEPTION 'كل الكميات يجب أن تكون أكبر من صفر'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.invoice_items WHERE invoice_id = inv.id AND product_id = (item ->> 'product_id')::UUID) THEN
      UPDATE public.product_warehouse_stock SET quantity = quantity - (item ->> 'quantity')::NUMERIC WHERE product_id = (item ->> 'product_id')::UUID AND warehouse_id = inv.warehouse_id AND quantity >= (item ->> 'quantity')::NUMERIC;
      IF NOT FOUND THEN RAISE EXCEPTION 'الكمية غير متوفرة للصنف الجديد'; END IF;
      PERFORM public.sync_product_total((item ->> 'product_id')::UUID);
    END IF;
  END LOOP;
  new_total := GREATEST(0, new_subtotal - CASE WHEN COALESCE(p_payload ->> 'discount_mode', inv.discount_mode) = 'percent' THEN new_subtotal * new_discount / 100 ELSE new_discount END + new_shipping);
  old_debt := COALESCE(inv.remaining_debt, 0); new_debt := CASE WHEN COALESCE(p_payload ->> 'payment_type', inv.payment_type) IN ('credit', 'آجل') THEN new_total ELSE 0 END;
  UPDATE public.invoice_items ii
  SET quantity = (x ->> 'quantity')::NUMERIC,
      price = COALESCE((x ->> 'price')::NUMERIC, ii.price),
      cost_price = COALESCE(p.cost_price, p.buy_price, 0)
  FROM jsonb_array_elements(new_items) x
  JOIN public.products p ON p.id = (x ->> 'product_id')::UUID
  WHERE ii.invoice_id = inv.id AND ii.product_id = (x ->> 'product_id')::UUID;
  DELETE FROM public.invoice_items WHERE invoice_id = inv.id AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(new_items) x WHERE (x ->> 'product_id')::UUID = invoice_items.product_id);
  INSERT INTO public.invoice_items(invoice_id, product_id, quantity, price, cost_price)
  SELECT inv.id, p.id, (x ->> 'quantity')::NUMERIC, COALESCE((x ->> 'price')::NUMERIC, 0), COALESCE(p.cost_price, p.buy_price, 0)
  FROM jsonb_array_elements(new_items) x
  JOIN public.products p ON p.id = (x ->> 'product_id')::UUID
  WHERE NOT EXISTS (SELECT 1 FROM public.invoice_items WHERE invoice_id = inv.id AND product_id = p.id);
  UPDATE public.invoices SET customer_name = COALESCE(p_payload ->> 'customer_name', customer_name), customer_phone = COALESCE(p_payload ->> 'customer_phone', customer_phone), customer_type = COALESCE(p_payload ->> 'customer_type', customer_type), notes = COALESCE(p_payload ->> 'notes', notes), subtotal_amount = new_subtotal, discount_amount = new_discount, discount_mode = COALESCE(p_payload ->> 'discount_mode', discount_mode), shipping_amount = new_shipping, total_amount = new_total, payment_type = COALESCE(p_payload ->> 'payment_type', payment_type), remaining_debt = new_debt WHERE id = inv.id;
  IF inv.customer_id IS NOT NULL THEN UPDATE public.customers SET balance = COALESCE(balance, 0) - old_debt + new_debt WHERE id = inv.customer_id; END IF;
  IF COALESCE(inv.payment_type, 'cash') IN ('cash', 'نقدي') AND inv.treasury_id IS NOT NULL THEN UPDATE public.treasuries SET balance = COALESCE(balance, 0) - inv.total_amount + new_total WHERE id = inv.treasury_id; END IF;
  RETURN (SELECT to_jsonb(i) FROM public.invoices i WHERE i.id = inv.id);
END;
$$;

GRANT EXECUTE ON FUNCTION public.soft_delete_invoice_atomic(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.restore_invoice_atomic(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.edit_invoice_atomic(UUID, JSONB) TO authenticated;
NOTIFY pgrst, 'reload schema';
