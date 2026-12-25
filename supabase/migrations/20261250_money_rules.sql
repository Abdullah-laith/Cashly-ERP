-- Money rules found in the final review. Every movement of cash gets a voucher or an invoice behind it,
-- and undoing a movement restores what it changed. Safe to run twice.

alter table public.vouchers add column if not exists applied jsonb;
comment on column public.vouchers.applied is 'Written by the server only: invoice id -> amount taken off its debt. {} marks a voucher made by a return.';
alter table public.invoices add column if not exists return_refund numeric(19,4) not null default 0;
comment on column public.invoices.return_refund is 'Cash given back when a credit invoice with payments was fully returned.';
alter table public.invoices add column if not exists recorded_at timestamptz;
alter table public.invoices alter column recorded_at set default now();
comment on column public.invoices.recorded_at is 'Real save time. created_at is the sale date the cashier may choose.';

-- The till always stored the discount as an amount, even when typed as a percent, but returns, edits and reports read it as a rate.
update public.invoices set discount_mode = 'amount',
  discount_amount = greatest(coalesce(subtotal_amount, 0) + coalesce(shipping_amount, 0) - coalesce(total_amount, 0), 0)
where discount_mode = 'percent';

CREATE OR REPLACE FUNCTION public.sale_before_limits(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  can_discount BOOLEAN := public.has_staff_permission('apply_discounts');
  org UUID := public.get_my_org_id();
  line JSONB; lines JSONB := '[]'::JSONB;
  qty NUMERIC; price NUMERIC; floor_price NUMERIC; product_name TEXT;
  subtotal NUMERIC := 0;
  discount NUMERIC := COALESCE((p_payload ->> 'discount_amount')::NUMERIC, 0);
  shipping NUMERIC := COALESCE((p_payload ->> 'shipping_amount')::NUMERIC, 0);
  total NUMERIC; received NUMERIC; result JSONB;
  kind TEXT := CASE WHEN COALESCE(p_payload ->> 'payment_type', 'cash') IN ('cash', 'نقدي') THEN 'cash' ELSE 'credit' END;
  method TEXT := COALESCE(NULLIF(p_payload ->> 'payment_method', ''), 'cash');
  box UUID := NULLIF(p_payload ->> 'treasury_id', '')::UUID;
BEGIN
  IF NOT public.has_staff_permission('pos_sell') THEN
    RAISE EXCEPTION 'ليس لديك صلاحية لهذه العملية' USING ERRCODE = '42501';
  END IF;
  IF method NOT IN ('cash', 'qi_card', 'zain_cash', 'balance', 'asia_pay', 'fib') THEN RAISE EXCEPTION 'راجع طريقة الدفع'; END IF;
  -- One day of room for a wrong computer clock; later than that would count as cash of a day that has not come.
  IF COALESCE((p_payload ->> 'created_at')::TIMESTAMPTZ, now()) > now() + interval '1 day' THEN RAISE EXCEPTION 'لا يمكن إصدار فاتورة بتاريخ مستقبلي'; END IF;
  FOR line IN SELECT value FROM jsonb_array_elements(COALESCE(p_payload -> 'items', '[]'::JSONB)) LOOP
    qty := (line ->> 'quantity')::NUMERIC;
    price := COALESCE((line ->> 'price')::NUMERIC, 0);
    IF qty IS NULL OR NOT (qty > 0 AND qty < 1e9 AND price >= 0 AND price < 1e12) OR qty <> trunc(qty) THEN RAISE EXCEPTION 'بيانات المنتج أو الكمية غير صحيحة'; END IF;
    SELECT p.name, LEAST(COALESCE(p.sell_price, 0), COALESCE(NULLIF(p.wholesale_price, 0), p.sell_price, 0))
      INTO product_name, floor_price
    FROM public.products p
    WHERE p.id = (line ->> 'product_id')::UUID
      AND (p.organization_id = org OR (p.organization_id IS NULL AND p.user_id = auth.uid()));
    -- unknown product: leave it to the sale body, which raises its own tenancy error
    IF FOUND AND NOT can_discount AND price < floor_price - 0.005 THEN
      RAISE EXCEPTION 'لا يمكنك البيع بأقل من سعر المنتج: % (ليس لديك صلاحية الخصم)', product_name USING ERRCODE = '42501';
    END IF;
    subtotal := subtotal + price * qty;
    lines := lines || jsonb_build_object('product_id', line ->> 'product_id', 'quantity', qty, 'price', price);
  END LOOP;
  IF NOT (shipping >= 0 AND shipping < 1e12) THEN RAISE EXCEPTION 'أجور التوصيل غير صحيحة'; END IF;
  IF discount < 0 OR discount > subtotal + 0.005 THEN RAISE EXCEPTION 'قيمة الخصم غير صحيحة'; END IF;
  IF discount > 0 AND NOT can_discount THEN
    RAISE EXCEPTION 'ليس لديك صلاحية تطبيق الخصم' USING ERRCODE = '42501';
  END IF;
  total := GREATEST(subtotal - discount + shipping, 0);
  received := COALESCE((p_payload ->> 'received_amount')::NUMERIC, 0);
  IF kind = 'cash' THEN
    received := total;  -- POS always sends received = total for cash
  ELSE
    IF NOT (received >= 0 AND received < 1e12) THEN RAISE EXCEPTION 'المبلغ المقبوض غير صحيح'; END IF;
    received := LEAST(received, total);
  END IF;
  -- Cash that arrives without a cash box would be missing from the closing.
  IF method = 'cash' AND received > 0 AND box IS NULL THEN
    SELECT t.id INTO box FROM public.treasuries t WHERE t.organization_id = org
    ORDER BY t.is_default DESC NULLS LAST, t.created_at, t.id LIMIT 1;
    IF box IS NULL THEN RAISE EXCEPTION 'اختر الصندوق قبل إتمام البيع'; END IF;
  END IF;
  result := public.create_sale_atomic__impl(p_payload || jsonb_build_object(
    'payment_type', kind, 'treasury_id', box, 'discount_mode', 'amount',
    'items', lines, 'subtotal_amount', subtotal, 'discount_amount', discount,
    'shipping_amount', shipping, 'total_amount', total, 'received_amount', received));
  UPDATE public.invoices SET payment_method = method WHERE id = (result ->> 'id')::UUID;
  RETURN result || jsonb_build_object('payment_method', method);
END $function$;

CREATE OR REPLACE FUNCTION public.create_sale_atomic__impl(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  owner_id UUID := auth.uid();
  org_id UUID := public.get_my_org_id();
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
  IF jsonb_array_length(items) <> (SELECT COUNT(DISTINCT (value ->> 'product_id')::UUID) FROM jsonb_array_elements(items)) THEN
    RAISE EXCEPTION 'لا يمكن تكرار المنتج في الفاتورة';
  END IF;

  normalized_customer_name := lower(regexp_replace(translate(COALESCE(customer_name_value, ''), 'أإآةى', 'اااهى'), '\s+', '', 'g'));
  normalized_customer_phone := regexp_replace(translate(COALESCE(customer_phone_value, ''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), '\s+', '', 'g');
  IF customer_id_value IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.customers c WHERE c.id = customer_id_value
      AND c.deleted_at IS NULL
      AND ((org_id IS NOT NULL AND c.organization_id = org_id) OR c.user_id = owner_id)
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
  IF coalesce(p_payload ->> 'payment_currency', '') ~ '^[A-Z]{3}$' AND coalesce(p_payload ->> 'exchange_rate', '') ~ '^[0-9]+(\.[0-9]+)?$' AND (p_payload ->> 'exchange_rate')::numeric > 0 THEN
    UPDATE public.invoices SET payment_currency = p_payload ->> 'payment_currency', exchange_rate = (p_payload ->> 'exchange_rate')::numeric
    WHERE id = created_invoice.id RETURNING * INTO created_invoice;
  END IF;

  FOR line_item IN SELECT value FROM jsonb_array_elements(items) LOOP
    product_id_value := (line_item ->> 'product_id')::UUID;
    requested := (line_item ->> 'quantity')::NUMERIC;
    UPDATE public.product_warehouse_stock
    SET quantity = quantity - requested
    WHERE product_id = product_id_value AND warehouse_id = warehouse_id_value;
    INSERT INTO public.invoice_items (invoice_id, product_id, quantity, price, cost_price)
    VALUES (created_invoice.id, product_id_value, requested, COALESCE((line_item ->> 'price')::NUMERIC, 0), (SELECT COALESCE(pc.cost_price, pc.buy_price, 0) FROM public.products pc WHERE pc.id = product_id_value));
    UPDATE public.products p SET quantity = COALESCE((SELECT SUM(s.quantity) FROM public.product_warehouse_stock s WHERE s.product_id = p.id), 0)
    WHERE p.id = product_id_value;
  END LOOP;

  IF created_invoice.customer_id IS NOT NULL AND payment_type_value IN ('credit', 'آجل', 'دين') AND debt_value <> 0 THEN
    UPDATE public.customers SET balance = COALESCE(balance, 0) + debt_value, last_invoice_date = NOW()
    WHERE id = created_invoice.customer_id;
  END IF;
  -- A down payment is a receipt like any later payment, so the closing, the ledger and a return all see it.
  IF received_value > 0 AND payment_type_value IN ('credit', 'آجل', 'دين') THEN
    INSERT INTO public.vouchers (type, amount, treasury_id, account_id, category, description, payment_method, user_id, organization_id, applied)
    VALUES ('receipt', received_value, treasury_id_value, created_invoice.customer_id, 'تسديد دين',
      'تحصيل دفعة من العميل ' || COALESCE(created_invoice.customer_name, '') || ' · دفعة أولى للفاتورة ' || COALESCE(created_invoice.invoice_number, ''),
      CASE WHEN COALESCE(NULLIF(p_payload ->> 'payment_method', ''), 'cash') = 'cash' THEN 'نقداً' ELSE 'بطاقة' END,
      owner_id, org_id, jsonb_build_object(created_invoice.id, received_value));
  ELSIF treasury_id_value IS NOT NULL AND received_value > 0 THEN
    UPDATE public.treasuries SET balance = COALESCE(balance, 0) + received_value WHERE id = treasury_id_value;
  END IF;

  RETURN to_jsonb(created_invoice);
END;
$function$;

CREATE OR REPLACE FUNCTION public.edit_invoice_atomic__impl(p_invoice_id uuid, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  uid UUID := auth.uid(); org UUID := public.get_my_org_id();
  inv public.invoices; item JSONB; old_item RECORD; new_qty NUMERIC; delta NUMERIC; new_items JSONB := COALESCE(p_payload -> 'items', '[]'::JSONB);
  new_subtotal NUMERIC; new_discount NUMERIC; new_shipping NUMERIC; new_total NUMERIC; paid NUMERIC;
  old_debt NUMERIC; new_debt NUMERIC; new_payment_type TEXT; new_discount_mode TEXT;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'يجب تسجيل الدخول أولاً'; END IF;
  SELECT * INTO inv FROM public.invoices WHERE id = p_invoice_id AND deleted_at IS NULL AND COALESCE(status, 'completed') <> 'returned' AND cashly_tenant_match(organization_id, user_id, org, uid) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'الفاتورة غير موجودة أو مرتجعة أو محذوفة'; END IF;
  IF inv.payment_status = 'cancelled' THEN RAISE EXCEPTION 'دين هذه الفاتورة ملغى ولا يمكن تعديلها'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(new_items) x WHERE NOT ((x ->> 'quantity')::NUMERIC BETWEEN 1 AND 1000000) OR (x ->> 'quantity')::NUMERIC <> trunc((x ->> 'quantity')::NUMERIC)) THEN
    RAISE EXCEPTION 'الكمية يجب أن تكون عدداً صحيحاً أكبر من صفر';
  END IF;
  new_discount := COALESCE((p_payload ->> 'discount_amount')::NUMERIC, inv.discount_amount, 0);
  new_shipping := COALESCE((p_payload ->> 'shipping_amount')::NUMERIC, inv.shipping_amount, 0);
  IF jsonb_array_length(new_items) = 0 THEN RAISE EXCEPTION 'يجب أن تحتوي الفاتورة على صنف واحد على الأقل'; END IF;
  new_payment_type := COALESCE(p_payload ->> 'payment_type', inv.payment_type);
  new_discount_mode := COALESCE(p_payload ->> 'discount_mode', inv.discount_mode);
  SELECT COALESCE(SUM((x ->> 'quantity')::NUMERIC * COALESCE(ii.price, p.sell_price, 0)), 0) INTO new_subtotal
  FROM jsonb_array_elements(new_items) x
  JOIN public.products p ON p.id = (x ->> 'product_id')::UUID
  LEFT JOIN public.invoice_items ii ON ii.invoice_id = inv.id AND ii.product_id = p.id;
  IF NOT (new_discount >= 0 AND new_shipping >= 0 AND new_shipping < 1e12)
     OR (new_discount_mode = 'percent' AND new_discount > 100)
     OR (COALESCE(new_discount_mode, 'amount') <> 'percent' AND new_discount > new_subtotal + 0.005) THEN
    RAISE EXCEPTION 'قيمة الخصم أو التوصيل غير صحيحة';
  END IF;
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
  new_total := GREATEST(0, new_subtotal - CASE WHEN new_discount_mode = 'percent' THEN new_subtotal * new_discount / 100 ELSE new_discount END + new_shipping);
  IF new_discount_mode = 'percent' THEN new_discount := round(new_subtotal * new_discount / 100, 4); END IF;
  new_discount_mode := 'amount';
  old_debt := COALESCE(inv.remaining_debt, 0);
  -- What the customer already paid stays paid.
  paid := CASE WHEN inv.payment_type IN ('credit', 'آجل', 'دين') THEN GREATEST(COALESCE(inv.total_amount, 0) - old_debt, 0) ELSE 0 END;
  IF paid > 0 AND new_payment_type NOT IN ('credit', 'آجل', 'دين') THEN RAISE EXCEPTION 'على الفاتورة دفعات سابقة، سجّل الباقي كدفعة من صفحة الديون'; END IF;
  IF new_total < paid THEN RAISE EXCEPTION 'المجموع الجديد أقل من المبلغ المدفوع، استخدم الإرجاع'; END IF;
  new_debt := CASE WHEN new_payment_type IN ('credit', 'آجل', 'دين') THEN new_total - paid ELSE 0 END;
  IF NOT public.controls_owner() THEN
    IF EXISTS (SELECT 1 FROM public.sale_limits l WHERE l.organization_id = org AND l.kind = 'discount' AND l.subject = uid
               AND new_discount * 100 > new_subtotal * l.cap AND new_discount > COALESCE(inv.discount_amount, 0)) THEN RAISE EXCEPTION 'الخصم يتجاوز سقفك، راجع المالك'; END IF;
    IF new_debt > old_debt AND EXISTS (SELECT 1 FROM public.sale_limits l JOIN public.customers c ON c.id = l.subject
               WHERE l.organization_id = org AND l.kind = 'credit' AND l.subject = inv.customer_id AND COALESCE(c.balance, 0) - old_debt + new_debt > l.cap) THEN RAISE EXCEPTION 'الدين يتجاوز سقف الزبون'; END IF;
  END IF;
  UPDATE public.invoice_items ii
  SET quantity = (x ->> 'quantity')::NUMERIC
  FROM jsonb_array_elements(new_items) x JOIN public.products p ON p.id = (x ->> 'product_id')::UUID
  WHERE ii.invoice_id = inv.id AND ii.product_id = (x ->> 'product_id')::UUID;
  DELETE FROM public.invoice_items WHERE invoice_id = inv.id AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(new_items) x WHERE (x ->> 'product_id')::UUID = invoice_items.product_id);
  INSERT INTO public.invoice_items(invoice_id, product_id, quantity, price, cost_price)
  SELECT inv.id, p.id, (x ->> 'quantity')::NUMERIC, COALESCE(p.sell_price, 0), COALESCE(p.cost_price, p.buy_price, 0)
  FROM jsonb_array_elements(new_items) x JOIN public.products p ON p.id = (x ->> 'product_id')::UUID
  WHERE NOT EXISTS (SELECT 1 FROM public.invoice_items WHERE invoice_id = inv.id AND product_id = p.id);
  UPDATE public.invoices SET customer_name = COALESCE(p_payload ->> 'customer_name', customer_name), customer_phone = COALESCE(p_payload ->> 'customer_phone', customer_phone), customer_type = COALESCE(p_payload ->> 'customer_type', customer_type), notes = COALESCE(p_payload ->> 'notes', notes), subtotal_amount = new_subtotal, discount_amount = new_discount, discount_mode = new_discount_mode, shipping_amount = new_shipping, total_amount = new_total, payment_type = new_payment_type, remaining_debt = new_debt, payment_status = CASE WHEN paid > 0 THEN CASE WHEN new_debt > 0 THEN 'partial' ELSE 'paid' END ELSE payment_status END WHERE id = inv.id;
  IF inv.customer_id IS NOT NULL THEN UPDATE public.customers SET balance = COALESCE(balance, 0) - old_debt + new_debt WHERE id = inv.customer_id; END IF;
  IF inv.treasury_id IS NOT NULL THEN
    UPDATE public.treasuries SET balance = COALESCE(balance, 0)
      - CASE WHEN COALESCE(inv.payment_type, 'cash') IN ('cash', 'نقدي') THEN COALESCE(inv.total_amount, 0) ELSE 0 END
      + CASE WHEN COALESCE(new_payment_type, 'cash') IN ('cash', 'نقدي') THEN new_total ELSE 0 END
    WHERE id = inv.treasury_id;
  END IF;
  RETURN (SELECT to_jsonb(i) FROM public.invoices i WHERE i.id = inv.id);
END $function$;

CREATE OR REPLACE FUNCTION public.return_invoice_atomic__impl(p_invoice_id uuid, p_reason text, p_restore_stock boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  owner_id UUID := auth.uid(); org_id UUID := public.get_my_org_id();
  invoice_row public.invoices; item_row RECORD; previous_debt NUMERIC; paid NUMERIC;
BEGIN
  IF owner_id IS NULL THEN RAISE EXCEPTION 'يجب تسجيل الدخول أولاً'; END IF;
  SELECT i.* INTO invoice_row FROM public.invoices i WHERE i.id = p_invoice_id AND i.deleted_at IS NULL
    AND ((org_id IS NOT NULL AND i.organization_id = org_id) OR (i.organization_id IS NULL AND i.user_id = owner_id)) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'الفاتورة غير موجودة أو لا تملك صلاحية الوصول إليها'; END IF;
  IF invoice_row.status = 'returned' THEN RAISE EXCEPTION 'الفاتورة مرتجعة مسبقاً'; END IF;
  IF p_restore_stock AND invoice_row.warehouse_id IS NULL THEN RAISE EXCEPTION 'مخزن الفاتورة غير موجود'; END IF;
  previous_debt := COALESCE(invoice_row.remaining_debt, 0);
  paid := CASE
    WHEN invoice_row.payment_type NOT IN ('credit', 'آجل', 'دين') THEN 0
    -- A cancelled debt also shows remaining 0, so only its receipts tell what was paid.
    WHEN invoice_row.payment_status = 'cancelled' THEN LEAST(COALESCE(invoice_row.total_amount, 0), GREATEST(COALESCE((
      SELECT SUM((v.applied ->> invoice_row.id::TEXT)::NUMERIC) FROM public.vouchers v
      WHERE v.organization_id = invoice_row.organization_id AND v.type = 'receipt' AND v.applied ? invoice_row.id::TEXT), 0) - COALESCE(invoice_row.refunded_amount, 0), 0))
    ELSE GREATEST(COALESCE(invoice_row.total_amount, 0) - previous_debt, 0) END;
  IF p_restore_stock THEN
    FOR item_row IN SELECT product_id, quantity FROM public.invoice_items WHERE invoice_id = invoice_row.id LOOP
      INSERT INTO public.product_warehouse_stock (product_id, warehouse_id, quantity, user_id, organization_id)
      VALUES (item_row.product_id, invoice_row.warehouse_id, item_row.quantity, owner_id, org_id)
      ON CONFLICT (product_id, warehouse_id) DO UPDATE SET quantity = public.product_warehouse_stock.quantity + EXCLUDED.quantity;
      UPDATE public.products p SET quantity = COALESCE((SELECT SUM(s.quantity) FROM public.product_warehouse_stock s WHERE s.product_id = p.id), 0) WHERE p.id = item_row.product_id;
    END LOOP;
  END IF;
  UPDATE public.invoices SET status = 'returned', remaining_debt = 0, return_previous_debt = previous_debt, return_refund = paid,
    return_reason = NULLIF(trim(p_reason), ''), returned_at = NOW(), stock_restored = COALESCE(p_restore_stock, FALSE)
  WHERE id = invoice_row.id;
  IF invoice_row.customer_id IS NOT NULL AND previous_debt <> 0 THEN UPDATE public.customers SET balance = COALESCE(balance, 0) - previous_debt WHERE id = invoice_row.customer_id; END IF;
  IF invoice_row.payment_type IN ('cash', 'نقدي') AND invoice_row.treasury_id IS NOT NULL THEN UPDATE public.treasuries SET balance = COALESCE(balance, 0) - invoice_row.total_amount WHERE id = invoice_row.treasury_id; END IF;
  -- The customer gets back what they paid on a credit invoice.
  IF paid > 0 THEN
    INSERT INTO public.vouchers (type, amount, account_id, category, description, payment_method, user_id, organization_id, applied)
    VALUES ('refund', paid, invoice_row.customer_id, 'مرتجع', 'إرجاع المدفوع من الفاتورة ' || COALESCE(invoice_row.invoice_number, ''),
      CASE WHEN COALESCE(invoice_row.payment_method, 'cash') = 'cash' THEN 'نقداً' ELSE 'بطاقة' END, owner_id, org_id, '{}');
  END IF;
  SELECT * INTO invoice_row FROM public.invoices WHERE id = p_invoice_id;
  RETURN to_jsonb(invoice_row) || jsonb_build_object('refunded', CASE WHEN invoice_row.payment_type IN ('cash', 'نقدي') THEN invoice_row.total_amount ELSE paid END);
END;
$function$;

CREATE OR REPLACE FUNCTION public.undo_return_invoice_atomic__impl(p_invoice_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  owner_id UUID := auth.uid(); org_id UUID := public.get_my_org_id();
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
  UPDATE public.invoices SET status = 'completed', remaining_debt = restored_debt, return_previous_debt = 0, return_refund = 0,
    return_reason = NULL, return_note = NULL, returned_at = NULL, stock_restored = FALSE WHERE id = invoice_row.id;
  IF invoice_row.customer_id IS NOT NULL AND restored_debt <> 0 THEN UPDATE public.customers SET balance = COALESCE(balance, 0) + restored_debt WHERE id = invoice_row.customer_id; END IF;
  IF invoice_row.payment_type IN ('cash', 'نقدي') AND invoice_row.treasury_id IS NOT NULL THEN UPDATE public.treasuries SET balance = COALESCE(balance, 0) + invoice_row.total_amount WHERE id = invoice_row.treasury_id; END IF;
  IF COALESCE(invoice_row.return_refund, 0) > 0 THEN
    INSERT INTO public.vouchers (type, amount, account_id, category, description, payment_method, user_id, organization_id, applied)
    VALUES ('receipt', invoice_row.return_refund, invoice_row.customer_id, 'إلغاء مرتجع', 'إلغاء إرجاع الفاتورة ' || COALESCE(invoice_row.invoice_number, ''),
      CASE WHEN COALESCE(invoice_row.payment_method, 'cash') = 'cash' THEN 'نقداً' ELSE 'بطاقة' END, owner_id, org_id, '{}');
  END IF;
  SELECT * INTO invoice_row FROM public.invoices WHERE id = p_invoice_id;
  RETURN to_jsonb(invoice_row);
END;
$function$;

CREATE OR REPLACE FUNCTION public.return_invoice_items_atomic(p_invoice_id uuid, p_items jsonb, p_reason text, p_restore_stock boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  owner_id UUID := auth.uid(); org_id UUID := public.get_my_org_id();
  inv public.invoices; line RECORD; req JSONB; qty INTEGER;
  gross NUMERIC := 0; goods NUMERIC; discount_value NUMERIC; ratio NUMERIC; net NUMERIC;
  debt_cut NUMERIC; refund NUMERIC; summary TEXT := ''; remaining_units INTEGER;
  in_drawer BOOLEAN; paid NUMERIC;
BEGIN
  IF owner_id IS NULL THEN RAISE EXCEPTION 'يجب تسجيل الدخول أولاً'; END IF;
  IF NOT (public.is_manager_or_above() OR public.has_staff_permission('manage_returns')) THEN RAISE EXCEPTION 'ليس لديك صلاحية لهذه العملية' USING ERRCODE = '42501'; END IF;
  SELECT i.* INTO inv FROM public.invoices i WHERE i.id = p_invoice_id AND i.deleted_at IS NULL
    AND ((org_id IS NOT NULL AND i.organization_id = org_id) OR (i.organization_id IS NULL AND i.user_id = owner_id)) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'الفاتورة غير موجودة أو لا تملك صلاحية الوصول إليها'; END IF;
  IF inv.status = 'returned' THEN RAISE EXCEPTION 'الفاتورة مرتجعة مسبقاً'; END IF;
  IF p_restore_stock AND inv.warehouse_id IS NULL THEN RAISE EXCEPTION 'مخزن الفاتورة غير موجود'; END IF;
  IF jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN RAISE EXCEPTION 'اختر الكميات المراد إرجاعها'; END IF;
  IF (SELECT count(*) <> count(DISTINCT r ->> 'item_id') FROM jsonb_array_elements(p_items) r) THEN RAISE EXCEPTION 'بند مكرر في طلب الإرجاع'; END IF;

  FOR req IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    qty := (req ->> 'quantity')::INTEGER;
    SELECT it.* INTO line FROM public.invoice_items it WHERE it.id = (req ->> 'item_id')::UUID AND it.invoice_id = inv.id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'بند غير موجود في هذه الفاتورة'; END IF;
    IF qty IS NULL OR qty <= 0 OR qty > line.quantity THEN RAISE EXCEPTION 'كمية الإرجاع غير صحيحة'; END IF;
    -- The page sends the quantity it shows, so a repeated request cannot return the same pieces twice.
    IF req ? 'was' AND (req ->> 'was')::NUMERIC IS DISTINCT FROM line.quantity::NUMERIC THEN RAISE EXCEPTION 'تغيّرت الفاتورة، حدّث الصفحة قبل الإرجاع'; END IF;
  END LOOP;

  SELECT COALESCE(SUM(it.quantity), 0) - (SELECT COALESCE(SUM((r ->> 'quantity')::INTEGER), 0) FROM jsonb_array_elements(p_items) r)
    INTO remaining_units FROM public.invoice_items it WHERE it.invoice_id = inv.id;
  IF remaining_units <= 0 THEN
    RETURN public.return_invoice_atomic__impl(p_invoice_id, p_reason, p_restore_stock);
  END IF;

  FOR req IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    qty := (req ->> 'quantity')::INTEGER;
    SELECT it.*, COALESCE(x.name, 'منتج') AS product_name INTO line FROM public.invoice_items it LEFT JOIN public.products x ON x.id = it.product_id WHERE it.id = (req ->> 'item_id')::UUID;
    gross := gross + qty * COALESCE(line.price, 0);
    summary := summary || CASE WHEN summary = '' THEN '' ELSE '، ' END || qty || ' × ' || line.product_name;
    IF qty = line.quantity THEN DELETE FROM public.invoice_items WHERE id = line.id;
    ELSE UPDATE public.invoice_items SET quantity = quantity - qty WHERE id = line.id; END IF;
    IF p_restore_stock AND line.product_id IS NOT NULL THEN
      INSERT INTO public.product_warehouse_stock (product_id, warehouse_id, quantity, user_id, organization_id)
      VALUES (line.product_id, inv.warehouse_id, qty, owner_id, org_id)
      ON CONFLICT (product_id, warehouse_id) DO UPDATE SET quantity = public.product_warehouse_stock.quantity + EXCLUDED.quantity;
      UPDATE public.products p SET quantity = COALESCE((SELECT SUM(s.quantity) FROM public.product_warehouse_stock s WHERE s.product_id = p.id), 0) WHERE p.id = line.product_id;
    END IF;
  END LOOP;

  goods := COALESCE(NULLIF(inv.subtotal_amount, 0), COALESCE(inv.total_amount, 0) - COALESCE(inv.shipping_amount, 0));
  -- What was really charged for the goods, whatever the discount fields say.
  discount_value := GREATEST(goods + COALESCE(inv.shipping_amount, 0) - COALESCE(inv.total_amount, 0), 0);
  ratio := CASE WHEN goods > 0 THEN GREATEST(goods - discount_value, 0) / goods ELSE 1 END;
  net := round(gross * ratio, 2);
  debt_cut := LEAST(GREATEST(COALESCE(inv.remaining_debt, 0), 0), net);
  paid := CASE WHEN inv.payment_type IN ('credit', 'آجل', 'دين') THEN CASE
      WHEN inv.payment_type NOT IN ('credit', 'آجل', 'دين') THEN 0
      -- A cancelled debt also shows remaining 0, so only its receipts tell what was paid.
      WHEN inv.payment_status = 'cancelled' THEN LEAST(COALESCE(inv.total_amount, 0), GREATEST(COALESCE((
        SELECT SUM((v.applied ->> inv.id::TEXT)::NUMERIC) FROM public.vouchers v
        WHERE v.organization_id = inv.organization_id AND v.type = 'receipt' AND v.applied ? inv.id::TEXT), 0) - COALESCE(inv.refunded_amount, 0), 0))
      ELSE GREATEST(COALESCE(inv.total_amount, 0) - GREATEST(COALESCE(inv.remaining_debt, 0), 0), 0) END ELSE COALESCE(inv.total_amount, 0) END;
  refund := LEAST(net - debt_cut, paid);

  UPDATE public.invoices SET
    subtotal_amount = GREATEST(COALESCE(subtotal_amount, 0) - gross, 0),
    discount_mode = 'amount', discount_amount = GREATEST(discount_value - (gross - net), 0),
    total_amount = GREATEST(COALESCE(total_amount, 0) - net, 0),
    remaining_debt = GREATEST(COALESCE(remaining_debt, 0) - debt_cut, 0),
    refunded_amount = COALESCE(refunded_amount, 0) + refund,
    return_note = concat_ws(' | ', NULLIF(return_note, ''), 'إرجاع جزئي: ' || summary || COALESCE(' — ' || NULLIF(trim(p_reason), ''), ''))
  WHERE id = inv.id;
  IF inv.customer_id IS NOT NULL AND debt_cut > 0 THEN UPDATE public.customers SET balance = COALESCE(balance, 0) - debt_cut WHERE id = inv.customer_id; END IF;

  IF refund > 0 THEN
    in_drawer := COALESCE(inv.payment_method, 'cash') = 'cash';
    INSERT INTO public.vouchers (type, amount, treasury_id, account_id, category, description, payment_method, user_id, organization_id, applied)
    VALUES ('refund', refund, CASE WHEN in_drawer AND inv.payment_type IN ('cash', 'نقدي') THEN inv.treasury_id END, inv.customer_id, 'مرتجع جزئي',
            'مرتجع جزئي من الفاتورة ' || COALESCE(inv.invoice_number, ''), CASE WHEN in_drawer THEN 'نقداً' ELSE COALESCE(inv.payment_method, 'بطاقة') END,
            owner_id, COALESCE(inv.organization_id, org_id), '{}');
  END IF;

  SELECT * INTO inv FROM public.invoices WHERE id = p_invoice_id;
  RETURN to_jsonb(inv) || jsonb_build_object('returned_value', net, 'debt_reduced', debt_cut, 'refunded', refund);
END $function$;

CREATE OR REPLACE FUNCTION public.soft_delete_invoice_atomic__impl(p_invoice_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  uid UUID := auth.uid(); org UUID := public.get_my_org_id();
  inv public.invoices; item RECORD; previous_debt NUMERIC := 0;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'يجب تسجيل الدخول أولاً'; END IF;
  SELECT * INTO inv FROM public.invoices WHERE id = p_invoice_id AND deleted_at IS NULL
    AND cashly_tenant_match(organization_id, user_id, org, uid) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'الفاتورة غير موجودة أو محذوفة مسبقاً'; END IF;
  previous_debt := COALESCE(inv.remaining_debt, 0);
  IF COALESCE(inv.status, 'completed') <> 'returned' THEN
    IF inv.payment_type IN ('credit', 'آجل', 'دين') AND COALESCE(inv.payment_status, '') <> 'cancelled' AND COALESCE(inv.total_amount, 0) > previous_debt THEN
      RAISE EXCEPTION 'على الفاتورة مبلغ مدفوع، أرجعها أولاً ثم احذفها';
    END IF;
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
$function$;

CREATE OR REPLACE FUNCTION public.edit_debt_invoice_atomic__impl(p_invoice_id uuid, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  uid UUID := auth.uid();
  org UUID := public.get_my_org_id();
  inv public.invoices;
  old_total NUMERIC; old_remaining NUMERIC; paid_before NUMERIC; new_total NUMERIC; new_remaining NUMERIC; customer_balance NUMERIC;
  payment_type_value TEXT := COALESCE(NULLIF(p_payload ->> 'payment_type', ''), 'credit');
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'يجب تسجيل الدخول أولاً'; END IF;
  IF org IS NULL THEN SELECT organization_id INTO org FROM public.user_profiles WHERE id = uid; END IF;
  SELECT * INTO inv FROM public.invoices
  WHERE id = p_invoice_id AND deleted_at IS NULL
    AND COALESCE(status, 'completed') <> 'returned'
    AND COALESCE(payment_status, '') <> 'cancelled'
    AND payment_type IN ('credit', 'آجل', 'دين')
    AND ((org IS NOT NULL AND organization_id = org) OR (organization_id IS NULL AND user_id = uid))
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'الفاتورة غير موجودة أو غير قابلة للتعديل'; END IF;
  IF payment_type_value NOT IN ('credit', 'آجل', 'دين') THEN RAISE EXCEPTION 'لإغلاق الدين استخدم تسجيل دفعة حتى يدخل المبلغ في الصندوق'; END IF;
  new_total := COALESCE(NULLIF(p_payload ->> 'total_amount', '')::NUMERIC, inv.total_amount, 0);
  IF NOT (new_total >= 0 AND new_total < 1e12) OR COALESCE(NULLIF(p_payload ->> 'subtotal_amount', '')::NUMERIC, 0) < 0
     OR COALESCE(NULLIF(p_payload ->> 'discount_amount', '')::NUMERIC, 0) < 0
     OR COALESCE(NULLIF(p_payload ->> 'shipping_amount', '')::NUMERIC, 0) < 0 THEN
    RAISE EXCEPTION 'المبالغ لا يمكن أن تكون سالبة';
  END IF;
  old_total := GREATEST(COALESCE(inv.total_amount, 0), 0);
  old_remaining := GREATEST(COALESCE(inv.remaining_debt, 0), 0);
  paid_before := LEAST(old_total, GREATEST(old_total - old_remaining, 0));
  IF new_total < paid_before THEN RAISE EXCEPTION 'المجموع الجديد أقل من المبلغ المدفوع، استخدم الإرجاع'; END IF;
  new_remaining := CASE WHEN payment_type_value IN ('credit', 'آجل', 'دين') THEN GREATEST(new_total - paid_before, 0) ELSE 0 END;
  UPDATE public.invoices
  SET customer_name = COALESCE(NULLIF(p_payload ->> 'customer_name', ''), customer_name),
      customer_phone = COALESCE(NULLIF(p_payload ->> 'customer_phone', ''), customer_phone),
      customer_type = COALESCE(NULLIF(p_payload ->> 'customer_type', ''), customer_type),
      notes = CASE WHEN p_payload ? 'notes' THEN NULLIF(p_payload ->> 'notes', '') ELSE notes END,
      subtotal_amount = COALESCE(NULLIF(p_payload ->> 'subtotal_amount', '')::NUMERIC, subtotal_amount),
      discount_amount = COALESCE(NULLIF(p_payload ->> 'discount_amount', '')::NUMERIC, discount_amount),
      discount_mode = COALESCE(NULLIF(p_payload ->> 'discount_mode', ''), discount_mode),
      shipping_amount = COALESCE(NULLIF(p_payload ->> 'shipping_amount', '')::NUMERIC, shipping_amount),
      total_amount = new_total,
      payment_type = payment_type_value,
      remaining_debt = new_remaining,
      payment_status = CASE WHEN new_remaining <= 0 THEN 'paid' ELSE 'partial' END
  WHERE id = inv.id;
  IF inv.customer_id IS NOT NULL THEN
    SELECT COALESCE(SUM(GREATEST(COALESCE(i.remaining_debt, 0), 0)), 0) INTO customer_balance
    FROM public.invoices i
    WHERE i.customer_id = inv.customer_id AND i.deleted_at IS NULL AND COALESCE(i.status, 'completed') <> 'returned';
    UPDATE public.customers SET balance = customer_balance, last_invoice_date = NOW() WHERE id = inv.customer_id;
  ELSE
    customer_balance := 0;
  END IF;
  RETURN jsonb_build_object('invoice_id', inv.id, 'total_amount', new_total, 'remaining_debt', new_remaining,
    'payment_type', payment_type_value, 'customer_balance', customer_balance);
END $function$;

CREATE OR REPLACE FUNCTION public.delete_customer_debt_permanently__impl(p_customer_id uuid, p_invoice_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  uid UUID := auth.uid();
  org UUID := public.get_my_org_id();
  invoice_count INTEGER;
  deleted_item_count INTEGER;
  deleted_invoice_count INTEGER;
  customer_balance NUMERIC;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'يجب تسجيل الدخول أولاً'; END IF;
  IF org IS NULL THEN SELECT organization_id INTO org FROM public.user_profiles WHERE id = uid; END IF;
  IF p_invoice_ids IS NULL OR cardinality(p_invoice_ids) = 0 THEN RAISE EXCEPTION 'لا توجد فواتير للحذف'; END IF;

  SELECT count(*) INTO invoice_count
  FROM public.invoices i
  WHERE i.id = ANY(p_invoice_ids)
    AND i.deleted_at IS NULL
    AND COALESCE(i.status, 'completed') <> 'returned'
    AND ((org IS NOT NULL AND i.organization_id = org) OR (i.organization_id IS NULL AND i.user_id = uid))
    AND i.customer_id IS NOT DISTINCT FROM p_customer_id
    AND COALESCE(i.remaining_debt, CASE WHEN i.payment_type IN ('credit', 'آجل', 'دين') THEN i.total_amount ELSE 0 END) > 0;
  IF invoice_count <> cardinality(p_invoice_ids) THEN
    RAISE EXCEPTION 'بعض الفواتير غير موجودة أو لا تملك صلاحية حذفها';
  END IF;

  DELETE FROM public.invoice_items WHERE invoice_id = ANY(p_invoice_ids);
  GET DIAGNOSTICS deleted_item_count = ROW_COUNT;
  DELETE FROM public.invoices WHERE id = ANY(p_invoice_ids);
  GET DIAGNOSTICS deleted_invoice_count = ROW_COUNT;
  IF deleted_invoice_count <> cardinality(p_invoice_ids) THEN
    RAISE EXCEPTION 'لم يتم حذف جميع الفواتير المطلوبة';
  END IF;

  IF p_customer_id IS NOT NULL THEN
    SELECT COALESCE(SUM(GREATEST(COALESCE(i.remaining_debt, 0), 0)), 0)
    INTO customer_balance
    FROM public.invoices i
    WHERE i.customer_id = p_customer_id
      AND i.deleted_at IS NULL
      AND COALESCE(i.status, 'completed') <> 'returned';
    UPDATE public.customers SET balance = customer_balance, last_invoice_date = NOW() WHERE id = p_customer_id;
  ELSE
    customer_balance := 0;
  END IF;

  RETURN jsonb_build_object('deleted_invoice_count', deleted_invoice_count, 'deleted_item_count', deleted_item_count, 'customer_balance', customer_balance);
END;
$function$;

-- Payments carry an optional request id (it becomes the voucher id), so a retry after a lost answer is not a second payment.

CREATE OR REPLACE FUNCTION public.record_debt_payment_by_invoice_ids__impl(p_invoice_ids uuid[], p_amount numeric, p_payment_method text DEFAULT 'نقداً'::text, p_description text DEFAULT NULL::text, p_request uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid UUID := auth.uid();
  v_org UUID := public.get_my_org_id();
  v_ids UUID[];
  v_found INTEGER := 0;
  v_before NUMERIC := 0;
  v_after NUMERIC := 0;
  v_left NUMERIC := p_amount;
  v_applied NUMERIC;
  v_new NUMERIC;
  v_applied_map JSONB := '{}';
  v_updated INTEGER := 0;
  v_changed INTEGER := 0;
  v_customer_ids UUID[];
  v_voucher_id UUID;
  v_voucher_org UUID;
  v_treasury public.treasuries;
  r RECORD;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'يجب تسجيل الدخول أولاً'; END IF;
  IF v_org IS NULL THEN SELECT up.organization_id INTO v_org FROM public.user_profiles up WHERE up.id = v_uid; END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'مبلغ الدفعة يجب أن يكون أكبر من صفر'; END IF;

  v_ids := ARRAY(SELECT DISTINCT x FROM unnest(COALESCE(p_invoice_ids, ARRAY[]::UUID[])) AS x WHERE x IS NOT NULL);
  IF cardinality(v_ids) = 0 THEN RAISE EXCEPTION 'لا توجد فواتير محددة للتسديد'; END IF;

  IF p_request IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(p_request::TEXT, 3));
    IF EXISTS (SELECT 1 FROM public.vouchers v WHERE v.id = p_request) THEN RAISE EXCEPTION 'هذه الدفعة مسجلة مسبقاً، حدّث الصفحة' USING ERRCODE = '23505'; END IF;
  END IF;
  -- Lock the selected invoices.
  PERFORM 1 FROM public.invoices i WHERE i.id = ANY(v_ids) FOR UPDATE;

  SELECT COUNT(*),
         COALESCE(SUM(GREATEST(COALESCE(i.remaining_debt, CASE WHEN i.payment_type IN ('credit', 'آجل', 'دين') THEN i.total_amount ELSE 0 END), 0)), 0)
  INTO v_found, v_before
  FROM public.invoices i
  WHERE i.id = ANY(v_ids)
    AND i.deleted_at IS NULL
    AND COALESCE(i.status, 'completed') <> 'returned'
    AND COALESCE(i.payment_status, '') <> 'cancelled'
    AND ((v_org IS NOT NULL AND i.organization_id = v_org) OR i.user_id = v_uid);
  IF v_found <> cardinality(v_ids) THEN RAISE EXCEPTION 'بعض الفواتير غير موجودة أو لا تملك صلاحية تسديدها'; END IF;
  IF v_before <= 0 THEN RAISE EXCEPTION 'الفواتير المحددة مسددة بالكامل مسبقاً'; END IF;
  IF p_amount > v_before + 0.0001 THEN RAISE EXCEPTION 'مبلغ الدفعة أكبر من المتبقي على الفواتير المحددة'; END IF;

  SELECT t.* INTO v_treasury
  FROM public.treasuries t
  WHERE ((v_org IS NOT NULL AND t.organization_id = v_org) OR (t.organization_id IS NULL AND t.user_id = v_uid))
  ORDER BY t.is_default DESC NULLS LAST, t.created_at ASC, t.id ASC
  LIMIT 1
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'أنشئ صندوقاً قبل تسجيل التحصيل'; END IF;

  -- Apply the payment to the oldest selected invoices first.
  FOR r IN
    SELECT i.id,
           GREATEST(COALESCE(i.remaining_debt, CASE WHEN i.payment_type IN ('credit', 'آجل', 'دين') THEN i.total_amount ELSE 0 END), 0) AS open_amount
    FROM public.invoices i
    WHERE i.id = ANY(v_ids)
    ORDER BY i.created_at ASC, i.id ASC
  LOOP
    EXIT WHEN v_left <= 0.0001;
    CONTINUE WHEN r.open_amount <= 0;
    v_applied := LEAST(v_left, r.open_amount);
    v_new := GREATEST(r.open_amount - v_applied, 0);
    UPDATE public.invoices i
    SET remaining_debt = v_new,
        paid_amount = GREATEST(COALESCE(i.total_amount, 0) - v_new, 0),
        payment_status = CASE WHEN v_new <= 0 THEN 'paid' ELSE 'partial' END
    WHERE i.id = r.id;
    GET DIAGNOSTICS v_changed = ROW_COUNT;
    IF v_changed <> 1 THEN RAISE EXCEPTION 'فشل تحديث الفاتورة %', r.id; END IF;
    v_updated := v_updated + 1;
    v_left := v_left - v_applied;
    v_applied_map := v_applied_map || jsonb_build_object(r.id, v_applied);
  END LOOP;
  IF v_updated = 0 OR v_left > 0.0001 THEN RAISE EXCEPTION 'لم يتم تحديث أي فاتورة للدين'; END IF;

  v_customer_ids := ARRAY(SELECT DISTINCT i.customer_id FROM public.invoices i WHERE i.id = ANY(v_ids) AND i.customer_id IS NOT NULL);
  SELECT COALESCE(v_org, (SELECT i.organization_id FROM public.invoices i WHERE i.id = ANY(v_ids) AND i.organization_id IS NOT NULL LIMIT 1)) INTO v_voucher_org;

  INSERT INTO public.vouchers (id, applied, category, type, amount, treasury_id, account_id, description, payment_method, user_id, organization_id)
  VALUES (COALESCE(p_request, gen_random_uuid()), v_applied_map, 'تسديد دين', 'receipt', p_amount, v_treasury.id,
          CASE WHEN cardinality(v_customer_ids) = 1 THEN v_customer_ids[1] ELSE NULL END,
          COALESCE(NULLIF(trim(p_description), ''), 'تحصيل دفعة من العميل'),
          p_payment_method, v_uid, v_voucher_org)
  RETURNING id INTO v_voucher_id;

  -- cash box balance: vouchers_apply_treasury trigger
  IF NOT FOUND THEN RAISE EXCEPTION 'فشل تحديث الصندوق'; END IF;

  -- Sync linked customers: balance = SUM(invoices.remaining_debt).
  UPDATE public.customers c
  SET balance = COALESCE((
        SELECT SUM(GREATEST(COALESCE(x.remaining_debt, CASE WHEN x.payment_type IN ('credit', 'آجل', 'دين') THEN x.total_amount ELSE 0 END), 0))
        FROM public.invoices x
        WHERE x.customer_id = c.id
          AND x.deleted_at IS NULL
          AND COALESCE(x.status, 'completed') <> 'returned'
          AND COALESCE(x.payment_status, '') <> 'cancelled'
      ), 0),
      last_invoice_date = NOW()
  WHERE c.id = ANY(v_customer_ids);

  SELECT COALESCE(SUM(GREATEST(COALESCE(i.remaining_debt, 0), 0)), 0) INTO v_after
  FROM public.invoices i
  WHERE i.id = ANY(v_ids);

  RETURN jsonb_build_object(
    'voucher_id', v_voucher_id,
    'customer_id', CASE WHEN cardinality(v_customer_ids) = 1 THEN v_customer_ids[1] ELSE NULL END,
    'amount', p_amount,
    'treasury_id', v_treasury.id,
    'updated_invoice_count', v_updated,
    'remaining_before', v_before,
    'remaining_after', v_after,
    'payment_status', CASE WHEN v_after <= 0 THEN 'paid' ELSE 'partial' END
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.record_debt_payment_by_invoice_ids(p_invoice_ids uuid[], p_amount numeric, p_payment_method text DEFAULT 'نقداً'::text, p_description text DEFAULT NULL::text, p_request uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT (public.has_staff_permission('manage_finance')) THEN RAISE EXCEPTION 'ليس لديك صلاحية لهذه العملية' USING ERRCODE = '42501'; END IF;
  RETURN public.record_debt_payment_by_invoice_ids__impl($1, $2, $3, $4, $5);
END $function$;

drop function if exists public.record_debt_payment_by_invoice_ids__impl(uuid[], numeric, text, text);
drop function if exists public.record_debt_payment_by_invoice_ids(uuid[], numeric, text, text);
revoke all on function public.record_debt_payment_by_invoice_ids__impl(uuid[], numeric, text, text, uuid) from public, anon, authenticated;
revoke all on function public.record_debt_payment_by_invoice_ids(uuid[], numeric, text, text, uuid) from public, anon;
grant execute on function public.record_debt_payment_by_invoice_ids(uuid[], numeric, text, text, uuid) to authenticated;

-- Deleting a debt receipt gives the debt back; a voucher made by a return cannot be deleted on its own.
create or replace function public.undo_linked_voucher() returns trigger
language plpgsql security definer set search_path to 'public' as $function$
declare
  part record;
  inv public.invoices;
begin
  if auth.uid() is null then return old; end if;
  if old.applied = '{}'::jsonb or (old.type = 'refund' and old.category in ('مرتجع', 'مرتجع جزئي')) then
    raise exception 'هذا السند ناتج عن إرجاع فاتورة ولا يُحذف وحده';
  end if;
  if old.applied is null then
    if old.type = 'receipt' and old.description like 'تحصيل دفعة من العميل%' then
      raise exception 'سند تحصيل قديم مرتبط بدين، لا يمكن حذفه';
    end if;
    return old;
  end if;
  for part in select key::uuid id, value::numeric amount from jsonb_each_text(old.applied) loop
    select * into inv from public.invoices where id = part.id and organization_id = old.organization_id for update;
    continue when not found;
    if inv.deleted_at is not null or inv.status = 'returned' or inv.payment_status = 'cancelled'
       or inv.payment_type not in ('credit', 'آجل', 'دين')
       or coalesce(inv.total_amount, 0) - coalesce(inv.remaining_debt, 0) < part.amount then
      raise exception 'تغيّرت الفاتورة % بعد هذا السند، لا يمكن حذفه', coalesce(inv.invoice_number, '');
    end if;
    update public.invoices set remaining_debt = coalesce(remaining_debt, 0) + part.amount,
      paid_amount = greatest(coalesce(total_amount, 0) - coalesce(remaining_debt, 0) - part.amount, 0),
      payment_status = case when coalesce(total_amount, 0) - coalesce(remaining_debt, 0) - part.amount > 0 then 'partial' end
    where id = inv.id;
    update public.customers set balance = coalesce(balance, 0) + part.amount where id = inv.customer_id;
  end loop;
  return old;
end $function$;
revoke all on function public.undo_linked_voucher() from public, anon, authenticated;
drop trigger if exists undo_linked_voucher on public.vouchers;
create trigger undo_linked_voucher before delete on public.vouchers for each row execute function public.undo_linked_voucher();

create or replace function public.stamp_voucher() returns trigger
language plpgsql set search_path to 'public' as $function$
begin
  if current_user in ('authenticated', 'anon') then new.created_at := now(); new.user_id := auth.uid(); new.applied := null; end if;
  return new;
end $function$;

CREATE OR REPLACE FUNCTION public.audit_row_change()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  n jsonb := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END;
  o jsonb := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END;
  r jsonb := COALESCE(n, o);
  row_key text := TG_TABLE_NAME || ':' || COALESCE(r ->> 'id', (r ->> 'product_id') || '/' || (r ->> 'warehouse_id')) || ',';
  seen text := COALESCE(current_setting('cashly.audited', true), '');
  act text; entity text := rtrim(TG_TABLE_NAME, 's'); info jsonb := '{}'::jsonb;
BEGIN
  -- One row per record per transaction: a sale's follow-up updates or a return's extra writes are not separate events.
  IF auth.uid() IS NULL THEN RETURN NULL; END IF;
  IF position(row_key IN seen) > 0 THEN
    -- create_sale_atomic stamps payment_method right after the insert; keep the sale's log row accurate.
    IF TG_TABLE_NAME = 'invoices' AND TG_OP = 'UPDATE' AND (n ->> 'payment_method') IS DISTINCT FROM (o ->> 'payment_method') THEN
      UPDATE public.audit_logs SET details = details || jsonb_build_object('payment', n ->> 'payment_method')
      WHERE entity_id = n ->> 'id' AND action = 'create_sale' AND created_at = now();
    END IF;
    RETURN NULL;
  END IF;
  -- These tables are also written by SECURITY DEFINER RPCs (current_user is then the owner); only direct edits are audited here.
  IF TG_TABLE_NAME IN ('products', 'customers', 'suppliers', 'product_warehouse_stock') AND current_user <> 'authenticated' THEN RETURN NULL; END IF;

  IF TG_OP = 'DELETE' THEN
    act := CASE TG_TABLE_NAME WHEN 'vouchers' THEN 'delete_voucher' WHEN 'expenses' THEN 'delete_voucher' WHEN 'product_warehouse_stock' THEN CASE WHEN COALESCE((o ->> 'quantity')::numeric, 0) <> 0 THEN 'update_stock' END ELSE 'permanent_delete' END;
    IF TG_TABLE_NAME = 'product_warehouse_stock' THEN
      entity := 'product';
      info := jsonb_build_object('product', (SELECT name FROM public.products WHERE id = (o ->> 'product_id')::uuid), 'from', (o ->> 'quantity')::numeric, 'to', 0);
    END IF;
    IF TG_TABLE_NAME = 'invoices' THEN
      info := jsonb_build_object('invoice_number', r ->> 'invoice_number', 'customer', r ->> 'customer_name', 'total', r ->> 'total_amount', 'debt', r ->> 'remaining_debt');
    ELSIF TG_TABLE_NAME = 'vouchers' THEN
      info := jsonb_build_object('type', r ->> 'type', 'amount', r ->> 'amount', 'payment_method', r ->> 'payment_method', 'category', r ->> 'category', 'title', r ->> 'description');
    ELSIF TG_TABLE_NAME = 'expenses' THEN
      info := jsonb_build_object('type', 'expense', 'amount', r ->> 'amount', 'title', r ->> 'title');
    END IF;
  ELSIF TG_OP = 'UPDATE' AND o ? 'deleted_at' AND (o ->> 'deleted_at') IS NULL AND (n ->> 'deleted_at') IS NOT NULL THEN
    act := CASE TG_TABLE_NAME WHEN 'invoices' THEN 'delete_invoice' WHEN 'customers' THEN 'delete_customer' WHEN 'products' THEN 'delete_product' WHEN 'purchases' THEN 'delete_purchase' ELSE 'delete_record' END;
  ELSIF TG_OP = 'UPDATE' AND (o ->> 'deleted_at') IS NOT NULL AND (n ->> 'deleted_at') IS NULL THEN
    act := 'restore_deleted';
  ELSIF TG_TABLE_NAME = 'invoices' THEN
    IF TG_OP = 'INSERT' THEN act := 'create_sale';
      IF abs(extract(epoch FROM now() - (n ->> 'created_at')::timestamptz)) > 43200 THEN info := jsonb_build_object('sale_date', n ->> 'created_at'); END IF;
    ELSIF COALESCE(n ->> 'status', '') = 'returned' AND COALESCE(o ->> 'status', '') <> 'returned' THEN
      act := 'return_invoice'; info := jsonb_build_object('reason', n ->> 'return_reason');
    ELSIF COALESCE(o ->> 'status', '') = 'returned' AND COALESCE(n ->> 'status', '') <> 'returned' THEN act := 'undo_return';
    ELSIF COALESCE((n ->> 'refunded_amount')::numeric, 0) > COALESCE((o ->> 'refunded_amount')::numeric, 0) THEN
      act := 'return_invoice'; info := jsonb_build_object('partial', true, 'refunded', n ->> 'refunded_amount');
    ELSIF COALESCE(n ->> 'payment_status', '') = 'cancelled' AND COALESCE(o ->> 'payment_status', '') <> 'cancelled' THEN
      act := 'cancel_debt'; info := jsonb_build_object('debt', o ->> 'remaining_debt', 'reason', n ->> 'debt_cancellation_reason');
    -- Debt payments only move remaining_debt / payment_status; their voucher row is the audited event.
    ELSIF (n - ARRAY['remaining_debt', 'payment_status', 'paid_amount', 'updated_at']) IS DISTINCT FROM (o - ARRAY['remaining_debt', 'payment_status', 'paid_amount', 'updated_at']) THEN
      act := 'edit_invoice'; info := jsonb_build_object('old_total', o ->> 'total_amount', 'old_payment', COALESCE(o ->> 'payment_method', o ->> 'payment_type'));
    END IF;
    info := info || jsonb_build_object('invoice_number', r ->> 'invoice_number', 'customer', r ->> 'customer_name', 'total', r ->> 'total_amount', 'payment', COALESCE(r ->> 'payment_method', r ->> 'payment_type'));
  ELSIF TG_TABLE_NAME = 'products' THEN
    IF TG_OP = 'INSERT' THEN act := 'create_product';
    ELSIF (n - ARRAY['quantity', 'updated_at']) IS DISTINCT FROM (o - ARRAY['quantity', 'updated_at']) THEN act := 'edit_product';
      IF (n ->> 'sell_price') IS DISTINCT FROM (o ->> 'sell_price') THEN info := jsonb_build_object('old_price', o ->> 'sell_price', 'new_price', n ->> 'sell_price'); END IF;
    END IF;
  ELSIF TG_TABLE_NAME = 'product_warehouse_stock' THEN
    IF COALESCE((n ->> 'quantity')::numeric, 0) IS DISTINCT FROM COALESCE((o ->> 'quantity')::numeric, 0) THEN
      act := 'update_stock'; entity := 'product';
      info := jsonb_build_object('product', (SELECT name FROM public.products WHERE id = (n ->> 'product_id')::uuid),
        'from', COALESCE((o ->> 'quantity')::numeric, 0), 'to', (n ->> 'quantity')::numeric);
    END IF;
  ELSIF TG_TABLE_NAME = 'vouchers' THEN
    IF TG_OP = 'INSERT' THEN
      act := CASE n ->> 'type' WHEN 'refund' THEN NULL WHEN 'supplier_payment' THEN 'supplier_payment'
        WHEN 'receipt' THEN CASE WHEN n ->> 'account_id' IS NOT NULL THEN 'debt_payment' ELSE 'create_voucher' END ELSE 'create_voucher' END;
    ELSIF (n ->> 'amount') IS DISTINCT FROM (o ->> 'amount') THEN
      act := 'edit_voucher'; info := jsonb_build_object('old_amount', o ->> 'amount');
    END IF;
    info := info || jsonb_build_object('type', r ->> 'type', 'amount', r ->> 'amount', 'payment_method', r ->> 'payment_method', 'category', r ->> 'category');
  ELSIF TG_TABLE_NAME = 'expenses' AND TG_OP = 'INSERT' THEN
    act := 'create_voucher'; info := jsonb_build_object('type', 'expense', 'amount', n ->> 'amount', 'title', n ->> 'title');
  ELSIF TG_TABLE_NAME = 'purchases' AND TG_OP = 'INSERT' THEN
    act := 'create_purchase';
  END IF;

  IF act IS NULL THEN RETURN NULL; END IF;
  IF TG_TABLE_NAME IN ('products', 'customers', 'suppliers') THEN info := info || jsonb_build_object('name', r ->> 'name'); END IF;
  IF TG_TABLE_NAME = 'purchases' THEN
    info := info || jsonb_build_object('supplier', r ->> 'supplier_name', 'product', r ->> 'product_name', 'quantity', r ->> 'quantity', 'total', r ->> 'total_cost');
  END IF;
  INSERT INTO public.audit_logs (action, entity_type, entity_id, details)
  VALUES (act, entity, COALESCE(r ->> 'id', r ->> 'product_id'), jsonb_strip_nulls(info));
  PERFORM set_config('cashly.audited', seen || row_key, true);
  RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION public.create_purchase_with_stock(supplier_name_param text, product_id_param uuid, product_name_param text, warehouse_id_param uuid, quantity_param numeric, unit_cost_param numeric, total_cost_param numeric, payment_type_param text DEFAULT 'cash'::text, request_param uuid DEFAULT NULL::uuid)
 RETURNS purchases
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  purchase_row public.purchases;
  owner_id UUID := auth.uid();
  org_id UUID := public.get_my_org_id();
  supplier_id_value UUID;
  treasury_id_value UUID;
  old_qty NUMERIC; old_cost NUMERIC;
BEGIN
  IF owner_id IS NULL THEN RAISE EXCEPTION 'يجب تسجيل الدخول أولاً'; END IF;
  IF NOT public.is_my_account_active() THEN RAISE EXCEPTION 'الحساب غير مفعّل' USING ERRCODE = '42501'; END IF;
  IF NOT (public.is_manager_or_above() OR public.has_staff_permission('manage_purchases')) THEN RAISE EXCEPTION 'ليس لديك صلاحية لهذه العملية' USING ERRCODE = '42501'; END IF;
  IF payment_type_param NOT IN ('cash', 'credit') THEN RAISE EXCEPTION 'طريقة دفع الشراء غير صحيحة'; END IF;
  -- The request id becomes the purchase id: a retry returns the saved row instead of buying twice.
  IF request_param IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(request_param::TEXT, 4));
    SELECT * INTO purchase_row FROM public.purchases WHERE id = request_param AND organization_id = org_id AND user_id = owner_id;
    IF FOUND THEN RETURN purchase_row; END IF;
  END IF;
  IF NOT (quantity_param < 1e9 AND unit_cost_param < 1e12 AND total_cost_param < 1e12) OR (product_id_param IS NOT NULL AND quantity_param <> trunc(quantity_param)) THEN
    RAISE EXCEPTION 'الكمية يجب أن تكون عدداً صحيحاً والسعر رقماً صحيحاً';
  END IF;
  IF warehouse_id_param IS NULL THEN RAISE EXCEPTION 'اختر المخزن'; END IF;
  IF quantity_param IS NULL OR quantity_param <= 0 OR unit_cost_param IS NULL OR unit_cost_param < 0 OR total_cost_param IS NULL OR total_cost_param < 0 THEN
    RAISE EXCEPTION 'الكمية أو سعر الشراء غير صحيح';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.warehouses w WHERE w.id = warehouse_id_param AND ((org_id IS NOT NULL AND w.organization_id = org_id) OR (w.organization_id IS NULL AND w.user_id = owner_id))) THEN
    RAISE EXCEPTION 'المخزن غير تابع لحسابك';
  END IF;
  IF product_id_param IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.products x WHERE x.id = product_id_param AND x.deleted_at IS NULL AND ((org_id IS NOT NULL AND x.organization_id = org_id) OR (x.organization_id IS NULL AND x.user_id = owner_id))) THEN
    RAISE EXCEPTION 'المنتج غير تابع لحسابك';
  END IF;
  IF NULLIF(trim(supplier_name_param), '') IS NULL THEN RAISE EXCEPTION 'اكتب اسم المورد'; END IF;

  SELECT s.id INTO supplier_id_value FROM public.suppliers s
  WHERE s.deleted_at IS NULL AND lower(trim(s.name)) = lower(trim(supplier_name_param))
    AND ((org_id IS NOT NULL AND s.organization_id = org_id) OR (s.organization_id IS NULL AND s.user_id = owner_id))
  ORDER BY s.created_at LIMIT 1;
  IF supplier_id_value IS NULL THEN
    INSERT INTO public.suppliers (name, balance, user_id, organization_id) VALUES (trim(supplier_name_param), 0, owner_id, org_id) RETURNING id INTO supplier_id_value;
  END IF;

  IF payment_type_param = 'cash' THEN
    SELECT t.id INTO treasury_id_value FROM public.treasuries t
    WHERE (org_id IS NOT NULL AND t.organization_id = org_id) OR (t.organization_id IS NULL AND t.user_id = owner_id)
    ORDER BY t.is_default DESC NULLS LAST, t.created_at ASC, t.id ASC LIMIT 1;
    IF treasury_id_value IS NULL THEN RAISE EXCEPTION 'لا يوجد صندوق لهذا المتجر'; END IF;
  END IF;

  IF product_id_param IS NOT NULL THEN
    SELECT COALESCE(SUM(s.quantity), 0) INTO old_qty FROM public.product_warehouse_stock s WHERE s.product_id = product_id_param;
    SELECT x.cost_price INTO old_cost FROM public.products x WHERE x.id = product_id_param;

    INSERT INTO public.product_warehouse_stock (product_id, warehouse_id, quantity, avg_cost, user_id, organization_id)
    VALUES (product_id_param, warehouse_id_param, quantity_param, unit_cost_param, owner_id, org_id)
    ON CONFLICT (product_id, warehouse_id) DO UPDATE SET
      quantity = public.product_warehouse_stock.quantity + EXCLUDED.quantity,
      avg_cost = CASE WHEN public.product_warehouse_stock.quantity + EXCLUDED.quantity <= 0 THEN EXCLUDED.avg_cost
        ELSE (GREATEST(public.product_warehouse_stock.quantity, 0) * COALESCE(public.product_warehouse_stock.avg_cost, 0) + EXCLUDED.quantity * EXCLUDED.avg_cost)
             / (GREATEST(public.product_warehouse_stock.quantity, 0) + EXCLUDED.quantity) END;

    UPDATE public.products SET
      cost_price = CASE WHEN old_qty > 0 AND old_cost IS NOT NULL THEN (old_qty * old_cost + quantity_param * unit_cost_param) / (old_qty + quantity_param) ELSE unit_cost_param END,
      buy_price = unit_cost_param,
      quantity = COALESCE((SELECT SUM(s.quantity) FROM public.product_warehouse_stock s WHERE s.product_id = product_id_param), 0)
    WHERE id = product_id_param;
  END IF;

  INSERT INTO public.purchases (id, supplier_name, supplier_id, product_id, product_name, warehouse_id, quantity, unit_cost, total_cost,
                                payment_type, treasury_id, money_applied, user_id, organization_id)
  VALUES (COALESCE(request_param, gen_random_uuid()), trim(supplier_name_param), supplier_id_value, product_id_param, product_name_param, warehouse_id_param, quantity_param, unit_cost_param, total_cost_param,
          payment_type_param, treasury_id_value, TRUE, owner_id, org_id)
  RETURNING * INTO purchase_row;
  PERFORM public.purchase_move_money(purchase_row, 1);
  RETURN purchase_row;
END $function$;

drop function if exists public.create_purchase_with_stock(text, uuid, text, uuid, numeric, numeric, numeric, text);
revoke all on function public.create_purchase_with_stock(text, uuid, text, uuid, numeric, numeric, numeric, text, uuid) from public, anon;
grant execute on function public.create_purchase_with_stock(text, uuid, text, uuid, numeric, numeric, numeric, text, uuid) to authenticated;

CREATE OR REPLACE FUNCTION public.process_invoice_correction(p_invoice uuid, p_original jsonb, p_proposed jsonb, p_reason text, p_request uuid DEFAULT NULL::uuid, p_accept boolean DEFAULT NULL::boolean)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 actor uuid:=auth.uid(); org uuid:=public.get_my_org_id(); inv public.invoices;
 req public.invoice_corrections; employee public.user_profiles; current_doc jsonb;
 mode text; items jsonb; candidate jsonb; result jsonb; costs jsonb; amount numeric;
begin
 if public.is_my_account_active() is not true or actor is null or org is null or public.has_staff_permission('view_sales') is not true then raise exception 'غير مسموح'; end if;
 if p_request is not null then
   if public.can_review_invoice_edits() is not true or p_accept is null then raise exception 'غير مسموح'; end if;
   select * into req from public.invoice_corrections where id=p_request and organization_id=org and state='pending' and requested_by<>actor for update;
   if not found then raise exception 'الطلب غير متاح أو تمت مراجعته'; end if;
   if not p_accept then
    update public.invoice_corrections set state='rejected',decided_by=actor,decided_at=now() where id=req.id;
    return 'rejected';
   end if;
   p_invoice:=req.invoice_id; p_original:=req.original; p_proposed:=req.proposed; p_reason:=req.reason;
 end if;
 select * into employee from public.user_profiles where id=coalesce(req.requested_by,actor) and organization_id=org and is_active for share;
 if not found or not coalesce(employee.permissions @> '{"view_sales":true,"pos_sell":true}',false) then raise exception 'تعذر التحقق من صلاحية الموظف'; end if;
 mode:=case when employee.permissions @> '{"request_invoice_edit":true}' then 'pending'
            when employee.permissions @> '{"edit_own_invoices":true}' then 'direct' end;
 if mode is null or (p_request is not null and mode<>'pending') then raise exception 'صلاحية التصحيح غير متاحة'; end if;
 select * into inv from public.invoices where id=p_invoice and organization_id=org and user_id=employee.id for update;
 if not found then raise exception 'الفاتورة غير متاحة لهذا الموظف'; end if;
 if p_request is null and exists(select 1 from public.invoice_corrections where invoice_id=inv.id and state='pending') then raise exception 'يوجد طلب قيد المراجعة'; end if;
 perform 1 from public.invoice_items where invoice_id=inv.id for update;
 current_doc:=public.invoice_correction_source(inv.id);
 if current_doc is null or p_original is distinct from current_doc then raise exception 'تغيّرت الفاتورة. حدّث السجل قبل التصحيح'; end if;
 if length(btrim(coalesce(p_reason,''))) not between 1 and 300 or length(p_proposed->>'name')>120 or length(p_proposed->>'phone')>32
 or jsonb_typeof(p_proposed->'items') is distinct from 'array' then raise exception 'بيانات التصحيح غير صالحة'; end if;
 items:=p_proposed->'items';
 if jsonb_array_length(items)=0 or jsonb_array_length(items)<>(select count(*) from public.invoice_items where invoice_id=inv.id)
 or (select count(distinct x->>'product_id') from jsonb_array_elements(items) x)<>jsonb_array_length(items)
 or exists(select 1 from jsonb_array_elements(items) x where jsonb_typeof(x->'quantity') is distinct from 'number'
 or (x->>'quantity')::numeric not between 1 and 1000000 or (x->>'quantity')::numeric<>trunc((x->>'quantity')::numeric) or not exists(select 1 from jsonb_array_elements(current_doc->'items') y where x-'quantity'=y-'quantity'))
 then raise exception 'راجع الأصناف والكميات'; end if;
 candidate:=jsonb_build_object('name',coalesce(p_proposed->>'name',''),'phone',coalesce(p_proposed->>'phone',''),'items',items);
 if items=current_doc->'items' and candidate->>'name'=coalesce(inv.customer_name,'') and candidate->>'phone'=coalesce(inv.customer_phone,'') then raise exception 'لم يتم تغيير أي حقل'; end if;
 if items<>current_doc->'items' then
   if coalesce(inv.payment_type,'') not in ('cash','نقدي') or coalesce(inv.payment_method,'cash')<>'cash'
    or coalesce((to_jsonb(inv)->>'received_amount')::numeric,inv.total_amount)<>inv.total_amount
    or coalesce((to_jsonb(inv)->>'exchange_rate')::numeric,1) not in (0,1)
    or coalesce(inv.remaining_debt,0)<>0 or inv.warehouse_id is null or coalesce(inv.discount_amount,0)<>0
    or coalesce(inv.shipping_amount,0)<>0 or inv.total_amount is distinct from
     (select sum(price*quantity) from public.invoice_items where invoice_id=inv.id)
   then raise exception 'تغيير الكمية متاح للبيع الكاش البسيط فقط. راجع المدير'; end if;
   select sum((x->>'price')::numeric*(x->>'quantity')::numeric) into amount from jsonb_array_elements(items) x;
 else amount:=inv.total_amount; end if;
 candidate:=candidate||jsonb_build_object('total',amount);
 if mode='direct' or p_request is not null then
   if items=current_doc->'items' then
    update public.invoices set customer_name=candidate->>'name',customer_phone=candidate->>'phone' where id=inv.id;
   else
    select jsonb_object_agg(product_id::text,cost_price) into costs from public.invoice_items where invoice_id=inv.id;
    result:=public.edit_invoice_atomic__impl(inv.id,jsonb_build_object('items',items,'customer_name',candidate->>'name','customer_phone',candidate->>'phone'));
    -- The legacy editor revalues every line. Corrections retain the sale's historical cost.
    update public.invoice_items set cost_price=(costs->>product_id::text)::numeric
     where invoice_id=inv.id and cost_price is distinct from (costs->>product_id::text)::numeric;
    if to_jsonb(inv)->>'received_amount' is not null then
      update public.invoices set received_amount=amount where id=inv.id;
    end if;
    if (result->>'total_amount')::numeric is distinct from amount then raise exception 'تعذّر مطابقة المبلغ'; end if;
   end if;
 end if;
 if p_request is null then
  insert into public.invoice_corrections(organization_id,invoice_id,requested_by,requested_name,original,proposed,reason,state,decided_by,decided_at)
   values(org,inv.id,actor,to_jsonb(employee)->>'full_name',current_doc,candidate,btrim(p_reason),mode,case when mode='direct' then actor end,case when mode='direct' then now() end);
  return mode;
 end if;
 update public.invoice_corrections set state='approved',decided_by=actor,decided_at=now() where id=req.id;
 return 'approved';
end $function$;

CREATE OR REPLACE FUNCTION public.convert_store_currency(p_currency text, p_factor numeric, p_rate numeric)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  org uuid := public.get_my_org_id();
  old_base text;
  owner uuid;
  d int := CASE WHEN p_currency = 'IQD' THEN 0 ELSE 2 END;
BEGIN
  SELECT o.owner_id INTO owner FROM organizations o WHERE o.id = org;
  IF org IS NULL OR owner IS DISTINCT FROM auth.uid() THEN RAISE EXCEPTION 'فقط مالك المتجر يقدر يغير العملة الأساسية'; END IF;
  IF p_currency !~ '^[A-Z]{3}$' OR coalesce(p_factor, 0) <= 0 OR coalesce(p_rate, 0) <= 0 THEN RAISE EXCEPTION 'عملة أو سعر صرف غير صالح'; END IF;
  IF NOT (p_factor < 1e9 AND p_rate < 1e9) THEN RAISE EXCEPTION 'عملة أو سعر صرف غير صالح'; END IF;
  -- A second click waits here, then sees the new currency and stops.
  PERFORM 1 FROM organizations WHERE id = org FOR UPDATE;
  SELECT coalesce(s.default_currency, 'IQD') INTO old_base FROM organization_settings s WHERE s.user_id = owner;
  IF old_base = p_currency THEN RAISE EXCEPTION 'هذه هي العملة الحالية'; END IF;

  -- vouchers / products triggers rewrite these balances; snapshot them and set them last.
  CREATE TEMP TABLE _cv_t ON COMMIT DROP AS SELECT id, balance FROM treasuries WHERE organization_id = org;
  CREATE TEMP TABLE _cv_s ON COMMIT DROP AS SELECT id, balance FROM suppliers WHERE organization_id = org;
  CREATE TEMP TABLE _cv_w ON COMMIT DROP AS SELECT product_id, warehouse_id, avg_cost FROM product_warehouse_stock WHERE organization_id = org;

  UPDATE sale_limits SET cap = round(cap * p_factor, d) WHERE organization_id = org AND kind = 'credit';
  UPDATE vouchers SET amount = round(amount * p_factor, d), applied = CASE WHEN applied IS NOT NULL THEN COALESCE((SELECT jsonb_object_agg(key, round(value::numeric * p_factor, d)) FROM jsonb_each_text(applied)), '{}') END WHERE organization_id = org;
  UPDATE products SET buy_price = round(buy_price * p_factor, d), sell_price = round(sell_price * p_factor, d), cost_price = round(cost_price * p_factor, d), wholesale_price = round(wholesale_price * p_factor, d) WHERE organization_id = org;
  UPDATE invoices SET total_amount = round(total_amount * p_factor, d), remaining_debt = round(remaining_debt * p_factor, d), discount = round(discount * p_factor, d), delivery_fee = round(delivery_fee * p_factor, d), paid_amount = round(paid_amount * p_factor, d), subtotal_amount = round(subtotal_amount * p_factor, d), discount_amount = round(discount_amount * p_factor, d), shipping_amount = round(shipping_amount * p_factor, d), return_previous_debt = round(return_previous_debt * p_factor, d), refunded_amount = round(refunded_amount * p_factor, d), return_refund = round(return_refund * p_factor, d), currency = p_currency WHERE organization_id = org;
  UPDATE invoice_items SET price = round(price * p_factor, d), cost_price = round(cost_price * p_factor, d) WHERE organization_id = org;
  UPDATE customers SET balance = round(balance * p_factor, d) WHERE organization_id = org;
  UPDATE accounts SET balance = round(balance * p_factor, d) WHERE organization_id = org;
  UPDATE cash_closings SET expected_balance = round(expected_balance * p_factor, d), actual_balance = round(actual_balance * p_factor, d), difference = round(difference * p_factor, d) WHERE organization_id = org;
  UPDATE expenses SET amount = round(amount * p_factor, d) WHERE organization_id = org;
  UPDATE installments SET total_amount = round(total_amount * p_factor, d) WHERE organization_id = org;
  UPDATE installment_items SET amount = round(amount * p_factor, d) WHERE organization_id = org;
  UPDATE journal_entries SET total_amount = round(total_amount * p_factor, d) WHERE organization_id = org;
  UPDATE journal_entry_lines SET debit = round(debit * p_factor, d), credit = round(credit * p_factor, d) WHERE organization_id = org;
  UPDATE ledger SET amount = round(amount * p_factor, d) WHERE organization_id = org;
  UPDATE purchases SET total_cost = round(total_cost * p_factor, d), unit_cost = round(unit_cost * p_factor, d) WHERE organization_id = org;
  UPDATE sales_invoices SET total_amount = round(total_amount * p_factor, d) WHERE organization_id = org;

  UPDATE treasuries t SET balance = round(x.balance * p_factor, d), currency = p_currency FROM _cv_t x WHERE t.id = x.id;
  UPDATE suppliers t SET balance = round(x.balance * p_factor, d) FROM _cv_s x WHERE t.id = x.id;
  UPDATE product_warehouse_stock t SET avg_cost = round(x.avg_cost * p_factor, d) FROM _cv_w x WHERE t.product_id = x.product_id AND t.warehouse_id = x.warehouse_id;

  UPDATE organizations SET currency = p_currency WHERE id = org;
  UPDATE organization_settings SET default_currency = p_currency, secondary_currency = old_base, exchange_rate = p_rate WHERE user_id = owner;
END $function$;

CREATE OR REPLACE FUNCTION public.set_exchange_rate(p_rate numeric)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  org uuid := public.get_my_org_id();
  current_rate numeric;
BEGIN
  IF org IS NULL THEN RAISE EXCEPTION 'لا يوجد متجر مرتبط بالحساب'; END IF;
  IF NOT (coalesce(p_rate, 0) > 0 AND coalesce(p_rate, 0) < 1e9) THEN RAISE EXCEPTION 'سعر صرف غير صالح'; END IF;
  IF NOT (public.has_staff_permission('manage_settings') OR public.has_staff_permission('pos_sell')) THEN
    RAISE EXCEPTION 'ليس لديك صلاحية لهذه العملية' USING ERRCODE = '42501';
  END IF;
  SELECT s.exchange_rate INTO current_rate FROM organization_settings s JOIN organizations o ON s.user_id = o.owner_id WHERE o.id = org;
  IF NOT public.has_staff_permission('manage_settings') AND coalesce(current_rate, 0) > 0
     AND (p_rate > current_rate * 1.2 OR p_rate < current_rate * 0.8) THEN
    RAISE EXCEPTION 'تغيير سعر الصرف أكثر من 20%% يحتاج صلاحية الإعدادات';
  END IF;
  UPDATE organization_settings s SET exchange_rate = p_rate FROM organizations o
  WHERE o.id = org AND s.user_id = o.owner_id AND s.secondary_currency IS NOT NULL;
END $function$;

-- One calculation of the drawer for the closing page, the dashboard and the saved closing.
-- It counts from the last closing before today, so sales after a closing or on a day nobody closed are not lost.
create or replace function public.drawer_totals(p_org uuid) returns jsonb
language sql stable security definer set search_path to 'public' as $function$
  with day as (select date_trunc('day', now() at time zone 'Asia/Baghdad') at time zone 'Asia/Baghdad' as start),
  prev as (select c.created_at, c.actual_balance from public.cash_closings c, day where c.organization_id = p_org and c.created_at < day.start order by c.created_at desc limit 1),
  span as (select coalesce((select created_at from prev), day.start) as since, day.start + interval '1 day' as until from day),
  inv as (
    select i.*, i.payment_type = 'cash' and coalesce(i.payment_method, '') in ('', 'cash') as drawer
    from public.invoices i, span
    where i.organization_id = p_org and i.deleted_at is null
      and (i.created_at >= span.since or i.returned_at >= span.since or i.recorded_at >= span.since)),
  sold as (select inv.* from inv, span where inv.created_at >= span.since and inv.created_at < span.until),
  cash_vouchers as (
    select v.type, v.amount from public.vouchers v, span
    where v.organization_id = p_org and v.created_at >= span.since
      and (nullif(trim(v.payment_method), '') is null or trim(v.payment_method) in ('نقداً', 'نقدي', 'نقدا', 'cash')))
  select jsonb_build_object(
    'since', (select since from span),
    'openingBalance', coalesce((select actual_balance from prev), 0),
    'cashSales', coalesce((select sum(coalesce(total_amount, 0) + coalesce(refunded_amount, 0)) from sold where drawer), 0),
    'creditSales', coalesce((select sum(total_amount) from sold where payment_type in ('credit', 'آجل', 'دين') and status is distinct from 'returned'), 0),
    'electronicSales', coalesce((select sum(total_amount) from sold where status is distinct from 'returned'
      and ((payment_type = 'cash' and not drawer) or payment_type in ('transfer', 'electronic', 'card', 'تحويل', 'بطاقة'))), 0),
    'debtPayments', coalesce((select sum(amount) from cash_vouchers where type = 'receipt'), 0),
    'returns', coalesce((select sum(total_amount) from inv, span where drawer and status = 'returned' and returned_at >= span.since), 0)
      + coalesce((select sum(amount) from cash_vouchers where type = 'refund'), 0),
    'expenses', coalesce((select sum(amount) from cash_vouchers where type = 'expense'), 0)
      + coalesce((select sum(e.amount) from public.expenses e, span where e.organization_id = p_org and e.created_at >= span.since), 0),
    'purchases', coalesce((select sum(amount) from cash_vouchers where type = 'supplier_payment'), 0)
      + coalesce((select sum(p.total_cost) from public.purchases p, span where p.organization_id = p_org and p.payment_type = 'cash'
        and p.money_applied and p.deleted_at is null and p.created_at at time zone 'UTC' >= span.since), 0),
    'backdated', coalesce((select sum(coalesce(total_amount, 0) + coalesce(refunded_amount, 0)) from inv, span
      where drawer and recorded_at >= span.since and created_at < span.since), 0))
$function$;
create or replace function public.drawer_expected_cash(p_org uuid) returns numeric
language sql stable security definer set search_path to 'public' as $function$
  select (t ->> 'openingBalance')::numeric + (t ->> 'cashSales')::numeric + (t ->> 'debtPayments')::numeric
    - (t ->> 'returns')::numeric - (t ->> 'expenses')::numeric - (t ->> 'purchases')::numeric
  from public.drawer_totals(p_org) t
$function$;
create or replace function public.drawer_report() returns jsonb
language plpgsql stable security definer set search_path to 'public' as $function$
begin
  if public.is_my_account_active() is not true or public.has_staff_permission('manage_finance') is not true then return null; end if;
  return public.drawer_totals(public.get_my_org_id());
end $function$;
revoke all on function public.drawer_totals(uuid), public.drawer_expected_cash(uuid), public.drawer_report() from public, anon, authenticated;
grant execute on function public.drawer_report() to authenticated;

-- A cashier without the customers permission could not save a sale with a typed customer: the insert worked, reading it back did not.

CREATE OR REPLACE FUNCTION public.find_or_create_customer(p_name text, p_phone text DEFAULT NULL::text, p_address text DEFAULT NULL::text, p_governorate text DEFAULT NULL::text, p_customer_type text DEFAULT 'in_store'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org uuid := public.get_my_org_id();
  v_user uuid := auth.uid();
  v_phone text := public.normalize_customer_phone(p_phone);
  v_name text := public.normalize_customer_name(p_name);
  v_customer public.customers;
begin
  if v_user is null then raise exception 'يجب تسجيل الدخول أولاً'; end if;
  if v_org is null or public.is_my_account_active() is not true or (public.has_staff_permission('pos_sell') or public.has_staff_permission('manage_customers')) is not true then
    raise exception 'ليس لديك صلاحية لهذه العملية' using errcode = '42501';
  end if;
  if v_phone = '' and v_name = '' then raise exception 'اكتب اسم أو هاتف الزبون'; end if;

  perform pg_advisory_xact_lock(hashtext('customer:' || coalesce(v_org::text, v_user::text)));

  if v_phone <> '' then
    select * into v_customer from public.customers c
    where c.deleted_at is null
      and (c.organization_id = v_org or (v_org is null and c.organization_id is null and c.user_id = v_user))
      and public.normalize_customer_phone(c.phone) = v_phone
    order by c.created_at limit 1;
  end if;

  if v_customer.id is null and v_name <> '' then
    select * into v_customer from public.customers c
    where c.deleted_at is null
      and (c.organization_id = v_org or (v_org is null and c.organization_id is null and c.user_id = v_user))
      and public.normalize_customer_name(c.name) = v_name
      and (v_phone = '' or public.normalize_customer_phone(c.phone) = '')
    order by c.created_at limit 1;
  end if;

  if v_customer.id is not null then
    if (v_phone <> '' and public.normalize_customer_phone(v_customer.phone) = '')
       or (nullif(trim(p_address), '') is not null and nullif(trim(v_customer.address), '') is null) then
      update public.customers
      set phone = coalesce(nullif(phone, ''), nullif(v_phone, '')),
          address = coalesce(nullif(trim(address), ''), nullif(trim(p_address), ''))
      where id = v_customer.id
      returning * into v_customer;
    end if;
    return jsonb_build_object('customer', case when public.has_staff_permission('manage_customers') then to_jsonb(v_customer) else jsonb_build_object('id', v_customer.id, 'name', v_customer.name, 'phone', v_customer.phone, 'address', v_customer.address, 'customer_type', v_customer.customer_type) end, 'created', false);
  end if;

  insert into public.customers (name, phone, address, governorate, customer_type, organization_id, user_id)
  values (
    coalesce(nullif(regexp_replace(trim(coalesce(p_name, '')), '\s+', ' ', 'g'), ''), v_phone),
    nullif(v_phone, ''),
    nullif(trim(p_address), ''),
    nullif(trim(p_governorate), ''),
    coalesce(nullif(p_customer_type, ''), 'in_store'),
    v_org,
    v_user
  )
  returning * into v_customer;
  return jsonb_build_object('customer', case when public.has_staff_permission('manage_customers') then to_jsonb(v_customer) else jsonb_build_object('id', v_customer.id, 'name', v_customer.name, 'phone', v_customer.phone, 'address', v_customer.address, 'customer_type', v_customer.customer_type) end, 'created', true);
end $function$;

-- A store that signs up in another currency gets its cash box in that currency.
create or replace function public.settings_currency_to_store() returns trigger
language plpgsql security definer set search_path to 'public' as $function$
begin
  update public.organizations set currency = new.default_currency
    where owner_id = new.user_id and new.default_currency is not null and currency is distinct from new.default_currency;
  update public.treasuries t set currency = new.default_currency from public.organizations o
    where o.owner_id = new.user_id and t.organization_id = o.id and coalesce(t.balance, 0) = 0
      and new.default_currency is not null and t.currency is distinct from new.default_currency
      and not exists (select 1 from public.invoices i where i.organization_id = o.id);
  return null;
end $function$;
revoke all on function public.settings_currency_to_store() from public, anon, authenticated;
drop trigger if exists settings_currency_to_store on public.organization_settings;
create trigger settings_currency_to_store after insert on public.organization_settings for each row execute function public.settings_currency_to_store();

-- Stores that signed up in another currency and have not sold yet.
update public.organizations o set currency = s.default_currency from public.organization_settings s
  where s.user_id = o.owner_id and s.default_currency is not null and o.currency is distinct from s.default_currency;
update public.treasuries t set currency = o.currency from public.organizations o
  where t.organization_id = o.id and t.currency is distinct from o.currency and coalesce(t.balance, 0) = 0
    and not exists (select 1 from public.invoices i where i.organization_id = o.id);

-- Old sale path without callers: it lowered stock without touching the warehouse.
drop function if exists public.create_sales_invoice_with_stock(jsonb, jsonb);
-- Legacy tables no page uses (convert_store_currency still converts them on the server).
revoke all on public.accounts, public.brands, public.categories, public.chart_of_accounts, public.installments, public.installment_items,
  public.journal_entries, public.journal_entry_lines, public.ledger, public.unit_templates, public.sales_invoices, public.purchase_items, public.user_roles
  from anon, authenticated;
notify pgrst, 'reload schema';
