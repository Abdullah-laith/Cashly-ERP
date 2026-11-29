-- Cashly ERP: atomic sales and returns.
-- Apply after the base schema and multi-warehouse migrations.

ALTER TABLE IF EXISTS public.products
  ADD COLUMN IF NOT EXISTS organization_id UUID,
  ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE IF EXISTS public.warehouses
  ADD COLUMN IF NOT EXISTS organization_id UUID,
  ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE IF EXISTS public.product_warehouse_stock
  ADD COLUMN IF NOT EXISTS organization_id UUID,
  ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE IF EXISTS public.customers
  ADD COLUMN IF NOT EXISTS organization_id UUID,
  ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE IF EXISTS public.treasuries
  ADD COLUMN IF NOT EXISTS organization_id UUID,
  ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE IF EXISTS public.customers
  ADD COLUMN IF NOT EXISTS balance NUMERIC(19,4) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_invoice_date TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE IF EXISTS public.invoice_items
  ADD COLUMN IF NOT EXISTS cost_price NUMERIC(19,4) NOT NULL DEFAULT 0;

ALTER TABLE IF EXISTS public.invoices
  ADD COLUMN IF NOT EXISTS invoice_number TEXT,
  ADD COLUMN IF NOT EXISTS customer_id UUID,
  ADD COLUMN IF NOT EXISTS total_amount NUMERIC(19,4) NOT NULL DEFAULT 0;
ALTER TABLE IF EXISTS public.product_warehouse_stock
  ADD COLUMN IF NOT EXISTS product_id UUID,
  ADD COLUMN IF NOT EXISTS warehouse_id UUID,
  ADD COLUMN IF NOT EXISTS quantity NUMERIC(15,2) NOT NULL DEFAULT 0;
ALTER TABLE IF EXISTS public.products
  ADD COLUMN IF NOT EXISTS name TEXT,
  ADD COLUMN IF NOT EXISTS quantity NUMERIC(15,2) NOT NULL DEFAULT 0;
ALTER TABLE IF EXISTS public.warehouses
  ADD COLUMN IF NOT EXISTS name TEXT;
ALTER TABLE IF EXISTS public.treasuries
  ADD COLUMN IF NOT EXISTS balance NUMERIC(19,4) DEFAULT 0;
ALTER TABLE IF EXISTS public.invoices
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'completed',
  ADD COLUMN IF NOT EXISTS return_reason TEXT,
  ADD COLUMN IF NOT EXISTS return_note TEXT,
  ADD COLUMN IF NOT EXISTS returned_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS stock_restored BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS return_previous_debt NUMERIC(19,4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS treasury_id UUID REFERENCES public.treasuries(id),
  ADD COLUMN IF NOT EXISTS organization_id UUID,
  ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS customer_name TEXT,
  ADD COLUMN IF NOT EXISTS customer_phone TEXT,
  ADD COLUMN IF NOT EXISTS customer_type TEXT,
  ADD COLUMN IF NOT EXISTS subtotal_amount NUMERIC(19,4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS discount_amount NUMERIC(19,4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS discount_mode TEXT NOT NULL DEFAULT 'amount',
  ADD COLUMN IF NOT EXISTS shipping_amount NUMERIC(19,4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS payment_type TEXT NOT NULL DEFAULT 'cash',
  ADD COLUMN IF NOT EXISTS remaining_debt NUMERIC(19,4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS notes TEXT,
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS deleted_by UUID,
  ADD COLUMN IF NOT EXISTS warehouse_id UUID REFERENCES public.warehouses(id);

CREATE OR REPLACE FUNCTION public.create_sale_atomic(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  owner_id UUID := auth.uid();
  org_id UUID := NULLIF(auth.jwt() ->> 'organization_id', '')::UUID;
  warehouse_id_value UUID := NULLIF(p_payload ->> 'warehouse_id', '')::UUID;
  treasury_id_value UUID := NULLIF(p_payload ->> 'treasury_id', '')::UUID;
  line_item JSONB;
  stock_row public.product_warehouse_stock;
  product_row public.products;
  requested NUMERIC;
  product_id_value UUID;
  created_invoice public.invoices;
  items JSONB := COALESCE(p_payload -> 'items', '[]'::JSONB);
  payment_type_value TEXT := COALESCE(p_payload ->> 'payment_type', 'cash');
  debt_value NUMERIC := COALESCE((p_payload ->> 'remaining_debt')::NUMERIC, 0);
  total_value NUMERIC := COALESCE((p_payload ->> 'total_amount')::NUMERIC, 0);
  tenant_ok BOOLEAN;
BEGIN
  IF owner_id IS NULL THEN RAISE EXCEPTION 'يجب تسجيل الدخول أولاً'; END IF;
  IF warehouse_id_value IS NULL THEN RAISE EXCEPTION 'اختر المخزن قبل إتمام البيع'; END IF;
  IF jsonb_array_length(items) = 0 THEN RAISE EXCEPTION 'يجب أن تحتوي الفاتورة على مادة واحدة على الأقل'; END IF;
  IF jsonb_array_length(items) <> (SELECT COUNT(DISTINCT value ->> 'product_id') FROM jsonb_array_elements(items)) THEN
    RAISE EXCEPTION 'لا يمكن تكرار المنتج في الفاتورة';
  END IF;

  IF NULLIF(p_payload ->> 'customer_id', '') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.customers c WHERE c.id = (p_payload ->> 'customer_id')::UUID
      AND ((org_id IS NOT NULL AND c.organization_id = org_id) OR (c.organization_id IS NULL AND c.user_id = owner_id))
  ) THEN RAISE EXCEPTION 'الزبون غير تابع لحسابك'; END IF;
  IF treasury_id_value IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.treasuries t WHERE t.id = treasury_id_value
      AND ((org_id IS NOT NULL AND t.organization_id = org_id) OR (t.organization_id IS NULL AND t.user_id = owner_id))
  ) THEN RAISE EXCEPTION 'الخزينة غير تابعة لحسابك'; END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.warehouses w
    WHERE w.id = warehouse_id_value
      AND ((org_id IS NOT NULL AND w.organization_id = org_id) OR (w.organization_id IS NULL AND w.user_id = owner_id))
  ) INTO tenant_ok;
  IF NOT tenant_ok THEN RAISE EXCEPTION 'المخزن غير تابع لحسابك'; END IF;

  -- Lock and validate every requested stock row before changing any data.
  FOR line_item IN SELECT value FROM jsonb_array_elements(items) ORDER BY value ->> 'product_id' LOOP
    product_id_value := (line_item ->> 'product_id')::UUID;
    requested := (line_item ->> 'quantity')::NUMERIC;
    IF product_id_value IS NULL OR requested IS NULL OR requested <= 0 THEN
      RAISE EXCEPTION 'بيانات المنتج أو الكمية غير صحيحة';
    END IF;
    SELECT p.* INTO product_row FROM public.products p
    WHERE p.id = product_id_value
      AND ((org_id IS NOT NULL AND p.organization_id = org_id) OR (p.organization_id IS NULL AND p.user_id = owner_id))
    FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'المنتج غير تابع لحسابك'; END IF;
    SELECT pws.* INTO stock_row FROM public.product_warehouse_stock pws
    WHERE pws.product_id = product_id_value AND pws.warehouse_id = warehouse_id_value
      AND ((org_id IS NOT NULL AND pws.organization_id = org_id) OR (pws.organization_id IS NULL AND pws.user_id = owner_id))
    FOR UPDATE;
    IF NOT FOUND OR COALESCE(stock_row.quantity, 0) < requested THEN
      RAISE EXCEPTION 'الكمية غير كافية للمنتج: %', product_row.name;
    END IF;
  END LOOP;

  INSERT INTO public.invoices (
    invoice_number, customer_id, customer_name, customer_phone, customer_type,
    subtotal_amount, discount_amount, discount_mode, shipping_amount, total_amount,
    payment_type, remaining_debt, created_at, notes, warehouse_id, treasury_id,
    status, user_id, organization_id, deleted_at
  ) VALUES (
    p_payload ->> 'invoice_number', NULLIF(p_payload ->> 'customer_id', '')::UUID,
    p_payload ->> 'customer_name', p_payload ->> 'customer_phone', p_payload ->> 'customer_type',
    COALESCE((p_payload ->> 'subtotal_amount')::NUMERIC, 0), COALESCE((p_payload ->> 'discount_amount')::NUMERIC, 0),
    COALESCE(p_payload ->> 'discount_mode', 'amount'), COALESCE((p_payload ->> 'shipping_amount')::NUMERIC, 0), total_value,
    payment_type_value, debt_value, COALESCE((p_payload ->> 'created_at')::TIMESTAMPTZ, NOW()), p_payload ->> 'notes',
    warehouse_id_value, treasury_id_value, 'completed', owner_id, org_id, NULL
  ) RETURNING * INTO created_invoice;

  FOR line_item IN SELECT value FROM jsonb_array_elements(items) LOOP
    product_id_value := (line_item ->> 'product_id')::UUID;
    requested := (line_item ->> 'quantity')::NUMERIC;
    UPDATE public.product_warehouse_stock
    SET quantity = quantity - requested
    WHERE product_id = product_id_value AND warehouse_id = warehouse_id_value;
    INSERT INTO public.invoice_items (invoice_id, product_id, quantity, price, cost_price)
    VALUES (created_invoice.id, product_id_value, requested, COALESCE((line_item ->> 'price')::NUMERIC, 0), COALESCE(product_row.cost_price, product_row.buy_price, 0));
    UPDATE public.products p SET quantity = COALESCE((SELECT SUM(s.quantity) FROM public.product_warehouse_stock s WHERE s.product_id = p.id), 0)
    WHERE p.id = product_id_value;
  END LOOP;

  IF created_invoice.customer_id IS NOT NULL AND payment_type_value IN ('credit', 'آجل') AND debt_value <> 0 THEN
    UPDATE public.customers SET balance = COALESCE(balance, 0) + debt_value, last_invoice_date = NOW()
    WHERE id = created_invoice.customer_id;
  END IF;
  IF payment_type_value IN ('cash', 'نقدي') AND treasury_id_value IS NOT NULL THEN
    UPDATE public.treasuries SET balance = COALESCE(balance, 0) + total_value WHERE id = treasury_id_value;
  END IF;

  RETURN to_jsonb(created_invoice);
END;
$$;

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

CREATE OR REPLACE FUNCTION public.undo_return_invoice_atomic(p_invoice_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  owner_id UUID := auth.uid(); org_id UUID := NULLIF(auth.jwt() ->> 'organization_id', '')::UUID;
  invoice_row public.invoices; item_row RECORD; restored_debt NUMERIC;
BEGIN
  IF owner_id IS NULL THEN RAISE EXCEPTION 'يجب تسجيل الدخول أولاً'; END IF;
  SELECT i.* INTO invoice_row FROM public.invoices i WHERE i.id = p_invoice_id AND i.deleted_at IS NULL
    AND ((org_id IS NOT NULL AND i.organization_id = org_id) OR (i.organization_id IS NULL AND i.user_id = owner_id)) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'الفاتورة غير موجودة أو لا تملك صلاحية الوصول إليها'; END IF;
  IF invoice_row.status <> 'returned' THEN RAISE EXCEPTION 'الفاتورة ليست مرتجعة'; END IF;
  IF COALESCE(invoice_row.stock_restored, FALSE) THEN
    FOR item_row IN SELECT product_id, quantity FROM public.invoice_items WHERE invoice_id = invoice_row.id LOOP
      UPDATE public.product_warehouse_stock SET quantity = quantity - item_row.quantity
      WHERE product_id = item_row.product_id AND warehouse_id = invoice_row.warehouse_id AND quantity >= item_row.quantity;
      IF NOT FOUND THEN RAISE EXCEPTION 'الكمية غير كافية لإلغاء إرجاع المنتج: %', item_row.product_id; END IF;
      UPDATE public.products p SET quantity = COALESCE((SELECT SUM(s.quantity) FROM public.product_warehouse_stock s WHERE s.product_id = p.id), 0) WHERE p.id = item_row.product_id;
    END LOOP;
  END IF;
  restored_debt := COALESCE(invoice_row.return_previous_debt, 0);
  UPDATE public.invoices SET status = 'completed', remaining_debt = restored_debt, return_previous_debt = 0,
    return_reason = NULL, return_note = NULL, returned_at = NULL, stock_restored = FALSE WHERE id = invoice_row.id;
  IF invoice_row.customer_id IS NOT NULL AND restored_debt <> 0 THEN UPDATE public.customers SET balance = COALESCE(balance, 0) + restored_debt WHERE id = invoice_row.customer_id; END IF;
  IF invoice_row.payment_type IN ('cash', 'نقدي') AND invoice_row.treasury_id IS NOT NULL THEN UPDATE public.treasuries SET balance = COALESCE(balance, 0) + invoice_row.total_amount WHERE id = invoice_row.treasury_id; END IF;
  SELECT * INTO invoice_row FROM public.invoices WHERE id = p_invoice_id;
  RETURN to_jsonb(invoice_row);
END;
$$;

GRANT EXECUTE ON FUNCTION public.create_sale_atomic(JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.return_invoice_atomic(UUID, TEXT, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.undo_return_invoice_atomic(UUID) TO authenticated;
NOTIFY pgrst, 'reload schema';

-- Backfill historical invoice line costs after the schema and RPC definitions.
ALTER TABLE IF EXISTS public.invoice_items
  ADD COLUMN IF NOT EXISTS cost_price NUMERIC(19,4) NOT NULL DEFAULT 0;
UPDATE public.invoice_items ii
SET cost_price = COALESCE(p.cost_price, p.buy_price, 0)
FROM public.products p
WHERE p.id = ii.product_id
  AND COALESCE(ii.cost_price, 0) = 0;

-- The edit RPC in soft_delete_and_edit.sql also refreshes cost_price from products.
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
