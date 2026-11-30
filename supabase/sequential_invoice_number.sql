-- Sequential, tenant-scoped invoice numbers for Cashly.
-- The counter lives per tenant on organization_settings (one row per auth user).
-- This deployment has no organizations row and no organization_id JWT claim, so the
-- previous organizations.invoice_counter approach could never assign a number.
ALTER TABLE public.organization_settings
  ADD COLUMN IF NOT EXISTS invoice_counter INTEGER NOT NULL DEFAULT 0;

-- Keep a legacy counter on organizations only when that table exists (inert here).
DO $$
BEGIN
  IF to_regclass('public.organizations') IS NOT NULL THEN
    ALTER TABLE public.organizations
      ADD COLUMN IF NOT EXISTS invoice_counter INTEGER NOT NULL DEFAULT 0;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS invoices_organization_invoice_number_idx
  ON public.invoices (organization_id, invoice_number);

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
  next_invoice_number INTEGER;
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

  FOR line_item IN SELECT value FROM jsonb_array_elements(items) ORDER BY value ->> 'product_id' LOOP
    product_id_value := (line_item ->> 'product_id')::UUID;
    requested := (line_item ->> 'quantity')::NUMERIC;
    IF product_id_value IS NULL OR requested IS NULL OR requested <= 0 THEN RAISE EXCEPTION 'بيانات المنتج أو الكمية غير صحيحة'; END IF;
    SELECT p.* INTO product_row FROM public.products p
    WHERE p.id = product_id_value
      AND ((org_id IS NOT NULL AND p.organization_id = org_id) OR (p.organization_id IS NULL AND p.user_id = owner_id))
    FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'المنتج غير تابع لحسابك'; END IF;
    SELECT pws.* INTO stock_row FROM public.product_warehouse_stock pws
    WHERE pws.product_id = product_id_value AND pws.warehouse_id = warehouse_id_value
      AND ((org_id IS NOT NULL AND pws.organization_id = org_id) OR (pws.organization_id IS NULL AND pws.user_id = owner_id))
    FOR UPDATE;
    IF NOT FOUND OR COALESCE(stock_row.quantity, 0) < requested THEN RAISE EXCEPTION 'الكمية غير كافية للمنتج: %', product_row.name; END IF;
  END LOOP;

  -- Assign the next per-tenant sequential invoice number. Serialize number
  -- generation per user so concurrent saves cannot reuse a number.
  PERFORM pg_advisory_xact_lock(hashtext(owner_id::text)::bigint);
  UPDATE public.organization_settings
  SET invoice_counter = COALESCE(invoice_counter, 0) + 1
  WHERE user_id = owner_id
  RETURNING invoice_counter INTO next_invoice_number;
  IF next_invoice_number IS NULL THEN
    -- Fallback only if the user's settings row is missing: continue after the
    -- highest number this user already has instead of failing the sale.
    SELECT COALESCE(MAX(substring(i.invoice_number FROM '^INV-0*([0-9]+)$')::INTEGER), 0) + 1
    INTO next_invoice_number
    FROM public.invoices i
    WHERE i.user_id = owner_id
      AND i.invoice_number ~ '^INV-[0-9]+$';
  END IF;

  INSERT INTO public.invoices (
    invoice_number, customer_id, customer_name, customer_phone, customer_type,
    subtotal_amount, discount_amount, discount_mode, shipping_amount, total_amount,
    payment_type, remaining_debt, created_at, notes, warehouse_id, treasury_id,
    status, user_id, organization_id, deleted_at
  ) VALUES (
    'INV-' || lpad(next_invoice_number::text, GREATEST(4, length(next_invoice_number::text)), '0'),
    NULLIF(p_payload ->> 'customer_id', '')::UUID, p_payload ->> 'customer_name',
    p_payload ->> 'customer_phone', p_payload ->> 'customer_type',
    COALESCE((p_payload ->> 'subtotal_amount')::NUMERIC, 0),
    COALESCE((p_payload ->> 'discount_amount')::NUMERIC, 0),
    COALESCE(p_payload ->> 'discount_mode', 'amount'),
    COALESCE((p_payload ->> 'shipping_amount')::NUMERIC, 0), total_value,
    payment_type_value, debt_value, COALESCE((p_payload ->> 'created_at')::TIMESTAMPTZ, NOW()),
    p_payload ->> 'notes', warehouse_id_value, treasury_id_value, 'completed', owner_id, org_id, NULL
  ) RETURNING * INTO created_invoice;

  FOR line_item IN SELECT value FROM jsonb_array_elements(items) LOOP
    product_id_value := (line_item ->> 'product_id')::UUID;
    requested := (line_item ->> 'quantity')::NUMERIC;
    UPDATE public.product_warehouse_stock SET quantity = quantity - requested
    WHERE product_id = product_id_value AND warehouse_id = warehouse_id_value;
    INSERT INTO public.invoice_items (invoice_id, product_id, quantity, price, cost_price)
    VALUES (created_invoice.id, product_id_value, requested, COALESCE((line_item ->> 'price')::NUMERIC, 0), COALESCE(product_row.cost_price, product_row.buy_price, 0));
    UPDATE public.products p SET quantity = COALESCE((SELECT SUM(s.quantity) FROM public.product_warehouse_stock s WHERE s.product_id = p.id), 0)
    WHERE p.id = product_id_value;
  END LOOP;
  IF created_invoice.customer_id IS NOT NULL AND payment_type_value IN ('credit', 'آجل') AND debt_value <> 0 THEN
    UPDATE public.customers SET balance = COALESCE(balance, 0) + debt_value, last_invoice_date = NOW() WHERE id = created_invoice.customer_id;
  END IF;
  IF payment_type_value IN ('cash', 'نقدي') AND treasury_id_value IS NOT NULL THEN
    UPDATE public.treasuries SET balance = COALESCE(balance, 0) + total_value WHERE id = treasury_id_value;
  END IF;
  RETURN to_jsonb(created_invoice);
END;
$$;

GRANT EXECUTE ON FUNCTION public.create_sale_atomic(JSONB) TO authenticated;
NOTIFY pgrst, 'reload schema';
