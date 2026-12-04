-- Keep legacy rows visible to their owner and make future atomic sales tenant-safe.
-- The application still supports rows created before organization_id was populated.

UPDATE public.invoices i
SET organization_id = p.organization_id
FROM public.user_profiles p
WHERE i.organization_id IS NULL
  AND i.user_id = p.id
  AND p.organization_id IS NOT NULL
  -- Historical per-user invoice numbers can collide within an organization.
  -- Keep colliding rows owner-scoped instead of violating the tenant unique index.
  AND NOT EXISTS (
    SELECT 1
    FROM public.invoices candidate
    JOIN public.user_profiles candidate_owner ON candidate_owner.id = candidate.user_id
    WHERE candidate.organization_id IS NULL
      AND candidate_owner.organization_id = p.organization_id
      AND candidate.invoice_number = i.invoice_number
      AND candidate.id <> i.id
  )
  AND (
    i.invoice_number IS NULL
    OR NOT EXISTS (
      SELECT 1
      FROM public.invoices existing
      WHERE existing.organization_id = p.organization_id
        AND existing.invoice_number = i.invoice_number
        AND existing.id <> i.id
    )
  );

UPDATE public.customers c
SET organization_id = p.organization_id
FROM public.user_profiles p
WHERE c.organization_id IS NULL
  AND c.user_id = p.id
  AND p.organization_id IS NOT NULL;

UPDATE public.vouchers v
SET organization_id = p.organization_id
FROM public.user_profiles p
WHERE v.organization_id IS NULL
  AND v.user_id = p.id
  AND p.organization_id IS NOT NULL;

NOTIFY pgrst, 'reload schema';
CREATE OR REPLACE FUNCTION public.create_sale_atomic(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  owner_id UUID := auth.uid();
  org_id UUID := NULLIF(auth.jwt() ->> 'organization_id', '')::UUID;
  payload_org_id UUID := NULLIF(p_payload ->> 'organization_id', '')::UUID;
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
  received_value NUMERIC := COALESCE((p_payload ->> 'received_amount')::NUMERIC, 0);
  tenant_ok BOOLEAN;
  customer_id_value UUID := NULLIF(p_payload ->> 'customer_id', '')::UUID;
  customer_name_value TEXT := NULLIF(trim(p_payload ->> 'customer_name'), '');
  customer_phone_value TEXT := NULLIF(trim(p_payload ->> 'customer_phone'), '');
  normalized_customer_name TEXT;
  normalized_customer_phone TEXT;
BEGIN
  IF owner_id IS NULL THEN RAISE EXCEPTION 'يجب تسجيل الدخول أولاً'; END IF;
  IF org_id IS NULL THEN
    SELECT organization_id INTO org_id FROM public.user_profiles WHERE id = owner_id;
  END IF;
  IF org_id IS NULL THEN org_id := payload_org_id; END IF;
  IF warehouse_id_value IS NULL THEN RAISE EXCEPTION 'اختر المخزن قبل إتمام البيع'; END IF;
  IF received_value < 0 OR received_value > total_value THEN RAISE EXCEPTION 'المبلغ المقبوض غير صحيح'; END IF;
  IF payment_type_value IN ('credit', 'آجل', 'دين') AND debt_value <> GREATEST(total_value - received_value, 0) THEN
    debt_value := GREATEST(total_value - received_value, 0);
  ELSIF payment_type_value IN ('cash', 'نقدي') THEN
    debt_value := 0;
  END IF;
  IF jsonb_array_length(items) = 0 THEN RAISE EXCEPTION 'يجب أن تحتوي الفاتورة على مادة واحدة على الأقل'; END IF;
  IF jsonb_array_length(items) <> (SELECT COUNT(DISTINCT value ->> 'product_id') FROM jsonb_array_elements(items)) THEN
    RAISE EXCEPTION 'لا يمكن تكرار المنتج في الفاتورة';
  END IF;

  normalized_customer_name := lower(regexp_replace(translate(COALESCE(customer_name_value, ''), 'أإآةى', 'اااهى'), '\s+', '', 'g'));
  normalized_customer_phone := regexp_replace(translate(COALESCE(customer_phone_value, ''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), '\s+', '', 'g');
  IF customer_id_value IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.customers c WHERE c.id = customer_id_value
      AND c.deleted_at IS NULL
      AND ((org_id IS NOT NULL AND c.organization_id = org_id) OR (c.organization_id IS NULL AND c.user_id = owner_id))
  ) THEN RAISE EXCEPTION 'الزبون غير تابع لحسابك'; END IF;
  -- A typed customer is new unless the user explicitly selected an existing one.
  -- Duplicate names and phone numbers are allowed; autocomplete remains optional.
  IF customer_id_value IS NULL AND (NULLIF(normalized_customer_phone, '') IS NOT NULL OR (NULLIF(customer_name_value, '') IS NOT NULL AND customer_name_value <> 'عميل نقدي')) THEN
    INSERT INTO public.customers (name, phone, address, customer_type, user_id, organization_id)
    VALUES (COALESCE(NULLIF(customer_name_value, ''), 'عميل جديد'), NULLIF(normalized_customer_phone, ''), p_payload ->> 'address', p_payload ->> 'customer_type', owner_id, org_id)
    RETURNING id INTO customer_id_value;
  END IF;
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
    p_payload ->> 'invoice_number', customer_id_value,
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

  IF created_invoice.customer_id IS NOT NULL AND payment_type_value IN ('credit', 'آجل', 'دين') AND debt_value <> 0 THEN
    UPDATE public.customers SET balance = COALESCE(balance, 0) + debt_value, last_invoice_date = NOW()
    WHERE id = created_invoice.customer_id;
  END IF;
  IF treasury_id_value IS NOT NULL AND received_value > 0 THEN
    UPDATE public.treasuries SET balance = COALESCE(balance, 0) + received_value WHERE id = treasury_id_value;
  END IF;

  RETURN to_jsonb(created_invoice);
END;
$$;

GRANT EXECUTE ON FUNCTION public.create_sale_atomic(JSONB) TO authenticated;
NOTIFY pgrst, 'reload schema';
