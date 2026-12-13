-- Security audit fixes (2026-12-13). Re-asserts the live has_staff_permission / guard_user_profile_update
-- so replaying 20261212 cannot bring back the old versions, and closes the staff-level gaps below.

-- Deactivated accounts lose every permission (was already live; pinned here for replays).
CREATE OR REPLACE FUNCTION public.has_staff_permission(permission_name text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT COALESCE(
    (SELECT COALESCE(is_super_admin, FALSE)
            OR (COALESCE(is_active, FALSE) AND (role IN ('owner','admin')
                OR COALESCE(permissions ->> permission_name, '') = 'true'))
     FROM public.user_profiles WHERE id = auth.uid()),
    EXISTS (SELECT 1 FROM public.organizations WHERE owner_id = auth.uid())
  )
$$;

-- Only the owner manages owner/admin accounts; a manage_users staff member cannot grant permissions
-- they lack or change another member who also manages users.
CREATE OR REPLACE FUNCTION public.guard_user_profile_update()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE is_boss boolean; is_admin boolean;
BEGIN
  IF auth.uid() IS NULL THEN RETURN NEW; END IF;
  IF NEW.is_super_admin IS DISTINCT FROM OLD.is_super_admin THEN
    RAISE EXCEPTION 'not allowed to change is_super_admin';
  END IF;
  IF (NEW.role IS DISTINCT FROM OLD.role OR NEW.permissions IS DISTINCT FROM OLD.permissions
      OR NEW.organization_id IS DISTINCT FROM OLD.organization_id OR NEW.is_active IS DISTINCT FROM OLD.is_active)
     AND (NEW.id = auth.uid() OR NOT public.has_staff_permission('manage_users')) THEN
    RAISE EXCEPTION 'not allowed to change role or permissions';
  END IF;
  IF NEW.id <> auth.uid() THEN
    is_boss := COALESCE((SELECT is_super_admin FROM public.user_profiles WHERE id = auth.uid()), FALSE)
      OR EXISTS (SELECT 1 FROM public.organizations WHERE id = OLD.organization_id AND owner_id = auth.uid());
    IF NOT is_boss AND (OLD.role IN ('owner','admin') OR NEW.role IN ('owner','admin')) THEN
      RAISE EXCEPTION 'only the owner can manage owner or admin accounts';
    END IF;
    is_admin := is_boss OR EXISTS (SELECT 1 FROM public.user_profiles WHERE id = auth.uid() AND role = 'admin' AND COALESCE(is_active, FALSE));
    IF NOT is_admin AND (NEW.role, NEW.permissions, NEW.is_active) IS DISTINCT FROM (OLD.role, OLD.permissions, OLD.is_active) THEN
      IF COALESCE(OLD.permissions ->> 'manage_users', '') = 'true' THEN
        RAISE EXCEPTION 'only the owner can manage another user manager' USING ERRCODE = '42501';
      END IF;
      IF EXISTS (SELECT 1 FROM jsonb_each_text(COALESCE(NEW.permissions, '{}'::jsonb)) granted
                 WHERE granted.value = 'true' AND COALESCE(OLD.permissions ->> granted.key, '') <> 'true'
                   AND NOT public.has_staff_permission(granted.key)) THEN
        RAISE EXCEPTION 'cannot grant a permission you do not have' USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- Cashiers sell through create_sale_atomic (SECURITY DEFINER); direct invoice / line writes are for managers only.
ALTER POLICY invoices_org_insert ON public.invoices WITH CHECK (
  is_my_account_active() AND ((organization_id = get_my_org_id()) OR ((organization_id IS NULL) AND (user_id = (SELECT auth.uid()))))
  AND is_manager_or_above());
ALTER POLICY invoice_items_org_insert ON public.invoice_items WITH CHECK (
  is_my_account_active() AND ((organization_id = get_my_org_id()) OR ((organization_id IS NULL) AND (user_id = (SELECT auth.uid()))))
  AND is_manager_or_above());
ALTER POLICY invoice_items_org_update ON public.invoice_items USING (
  is_my_account_active() AND ((organization_id = get_my_org_id()) OR ((organization_id IS NULL) AND (user_id = (SELECT auth.uid()))))
  AND is_manager_or_above());

-- The sale stores its own payment method, so cashiers no longer patch invoices after the sale.
CREATE OR REPLACE FUNCTION public.create_sale_atomic(p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  can_discount BOOLEAN := public.has_staff_permission('apply_discounts');
  org UUID := public.get_my_org_id();
  line JSONB; lines JSONB := '[]'::JSONB;
  qty NUMERIC; price NUMERIC; floor_price NUMERIC; product_name TEXT;
  subtotal NUMERIC := 0;
  discount NUMERIC := COALESCE((p_payload ->> 'discount_amount')::NUMERIC, 0);
  shipping NUMERIC := COALESCE((p_payload ->> 'shipping_amount')::NUMERIC, 0);
  total NUMERIC; received NUMERIC; result JSONB;
BEGIN
  IF NOT public.has_staff_permission('pos_sell') THEN
    RAISE EXCEPTION 'ليس لديك صلاحية لهذه العملية' USING ERRCODE = '42501';
  END IF;

  FOR line IN SELECT value FROM jsonb_array_elements(COALESCE(p_payload -> 'items', '[]'::JSONB)) LOOP
    qty := (line ->> 'quantity')::NUMERIC;
    price := COALESCE((line ->> 'price')::NUMERIC, 0);
    IF qty IS NULL OR qty <= 0 OR price < 0 THEN RAISE EXCEPTION 'بيانات المنتج أو الكمية غير صحيحة'; END IF;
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

  IF shipping < 0 THEN RAISE EXCEPTION 'أجور التوصيل غير صحيحة'; END IF;
  IF discount < 0 OR discount > subtotal + 0.005 THEN RAISE EXCEPTION 'قيمة الخصم غير صحيحة'; END IF;
  IF discount > 0 AND NOT can_discount THEN
    RAISE EXCEPTION 'ليس لديك صلاحية تطبيق الخصم' USING ERRCODE = '42501';
  END IF;
  total := GREATEST(subtotal - discount + shipping, 0);

  received := COALESCE((p_payload ->> 'received_amount')::NUMERIC, 0);
  IF COALESCE(p_payload ->> 'payment_type', 'cash') IN ('cash', 'نقدي') THEN
    received := total;  -- POS always sends received = total for cash
  ELSE
    received := LEAST(received, total);
  END IF;

  result := public.create_sale_atomic__impl(p_payload || jsonb_build_object(
    'items', lines, 'subtotal_amount', subtotal, 'discount_amount', discount,
    'shipping_amount', shipping, 'total_amount', total, 'received_amount', received));
  IF p_payload ->> 'payment_method' IN ('cash', 'qi_card', 'zain_cash', 'balance') THEN
    UPDATE public.invoices SET payment_method = p_payload ->> 'payment_method' WHERE id = (result ->> 'id')::UUID;
    result := result || jsonb_build_object('payment_method', p_payload ->> 'payment_method');
  END IF;
  RETURN result;
END $$;

-- Money guard: only managers (or delete_records) edit invoices directly, payment method included,
-- and a cashier without manage_customers may only change a customer's address.
CREATE OR REPLACE FUNCTION public.guard_money_columns()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN RETURN NEW; END IF;

  IF TG_TABLE_NAME IN ('suppliers', 'customers') THEN
    IF TG_OP = 'INSERT' AND COALESCE(NEW.balance, 0) <> 0
       OR TG_OP = 'UPDATE' AND NEW.balance IS DISTINCT FROM OLD.balance THEN
      RAISE EXCEPTION 'balance can only change through invoices, purchases or vouchers' USING ERRCODE = '42501';
    END IF;
    IF TG_TABLE_NAME = 'customers' AND TG_OP = 'UPDATE'
       AND NOT (public.is_manager_or_above() OR public.has_staff_permission('manage_customers'))
       AND (to_jsonb(NEW) - 'address' - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'address' - 'updated_at') THEN
      RAISE EXCEPTION 'customer changes require the manage customers permission' USING ERRCODE = '42501';
    END IF;

  ELSIF TG_TABLE_NAME = 'purchases' THEN
    IF TG_OP = 'INSERT' THEN
      NEW.money_applied := FALSE;
    ELSIF NEW.money_applied IS DISTINCT FROM OLD.money_applied
       OR (OLD.money_applied AND (NEW.total_cost, NEW.payment_type, NEW.treasury_id, NEW.supplier_id)
           IS DISTINCT FROM (OLD.total_cost, OLD.payment_type, OLD.treasury_id, OLD.supplier_id)) THEN
      RAISE EXCEPTION 'money fields of a posted purchase cannot be edited directly' USING ERRCODE = '42501';
    END IF;

  ELSIF TG_TABLE_NAME = 'invoices' AND TG_OP = 'UPDATE' THEN
    IF NOT (public.is_manager_or_above() OR public.has_staff_permission('delete_records'))
       AND (to_jsonb(NEW) - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'updated_at') THEN
      RAISE EXCEPTION 'invoice changes require a manager' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- Deactivated staff stop reading the team, store and settings (own profile row stays readable).
ALTER POLICY user_profiles_select ON public.user_profiles USING (
  (id = (SELECT auth.uid())) OR (is_my_account_active() AND organization_id IS NOT NULL AND organization_id = get_my_org_id()));
ALTER POLICY organizations_member_select ON public.organizations USING (
  (owner_id = (SELECT auth.uid())) OR (is_my_account_active() AND id = get_my_org_id()));
ALTER POLICY org_settings_select ON public.organization_settings USING (
  (user_id = (SELECT auth.uid())) OR (is_my_account_active() AND ((organization_id = get_my_org_id())
    OR (user_id IN (SELECT organizations.owner_id FROM public.organizations WHERE organizations.id = get_my_org_id())))));

-- Debt edits: credit invoices only, no negative amounts.
CREATE OR REPLACE FUNCTION public.edit_debt_invoice_atomic__impl(p_invoice_id uuid, p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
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

  IF payment_type_value NOT IN ('credit', 'آجل', 'دين', 'cash', 'نقدي') THEN RAISE EXCEPTION 'نوع الدفع غير صحيح'; END IF;
  new_total := COALESCE(NULLIF(p_payload ->> 'total_amount', '')::NUMERIC, inv.total_amount, 0);
  IF new_total < 0 OR COALESCE(NULLIF(p_payload ->> 'subtotal_amount', '')::NUMERIC, 0) < 0
     OR COALESCE(NULLIF(p_payload ->> 'discount_amount', '')::NUMERIC, 0) < 0
     OR COALESCE(NULLIF(p_payload ->> 'shipping_amount', '')::NUMERIC, 0) < 0 THEN
    RAISE EXCEPTION 'المبالغ لا يمكن أن تكون سالبة';
  END IF;

  old_total := GREATEST(COALESCE(inv.total_amount, 0), 0);
  old_remaining := GREATEST(COALESCE(inv.remaining_debt, 0), 0);
  paid_before := LEAST(old_total, GREATEST(old_total - old_remaining, 0));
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
END $$;

-- Invoice edits: no negative amounts or prices, and the cash box follows the old and the new payment type.
CREATE OR REPLACE FUNCTION public.edit_invoice_atomic__impl(p_invoice_id uuid, p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  uid UUID := auth.uid(); org UUID := public.get_my_org_id();
  inv public.invoices; item JSONB; old_item RECORD; new_qty NUMERIC; delta NUMERIC; new_items JSONB := COALESCE(p_payload -> 'items', '[]'::JSONB);
  new_subtotal NUMERIC := COALESCE((p_payload ->> 'subtotal_amount')::NUMERIC, 0); new_discount NUMERIC := COALESCE((p_payload ->> 'discount_amount')::NUMERIC, 0); new_shipping NUMERIC := COALESCE((p_payload ->> 'shipping_amount')::NUMERIC, 0); new_total NUMERIC;
  old_debt NUMERIC; new_debt NUMERIC; new_payment_type TEXT;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'يجب تسجيل الدخول أولاً'; END IF;
  SELECT * INTO inv FROM public.invoices WHERE id = p_invoice_id AND deleted_at IS NULL AND COALESCE(status, 'completed') <> 'returned' AND cashly_tenant_match(organization_id, user_id, org, uid) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'الفاتورة غير موجودة أو مرتجعة أو محذوفة'; END IF;
  IF jsonb_array_length(new_items) = 0 THEN RAISE EXCEPTION 'يجب أن تحتوي الفاتورة على صنف واحد على الأقل'; END IF;
  IF new_subtotal < 0 OR new_discount < 0 OR new_shipping < 0
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(new_items) x WHERE COALESCE((x ->> 'price')::NUMERIC, 0) < 0) THEN
    RAISE EXCEPTION 'المبالغ والأسعار لا يمكن أن تكون سالبة';
  END IF;
  new_payment_type := COALESCE(p_payload ->> 'payment_type', inv.payment_type);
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
  old_debt := COALESCE(inv.remaining_debt, 0); new_debt := CASE WHEN new_payment_type IN ('credit', 'آجل') THEN new_total ELSE 0 END;
  UPDATE public.invoice_items ii
  SET quantity = (x ->> 'quantity')::NUMERIC, price = COALESCE((x ->> 'price')::NUMERIC, ii.price), cost_price = COALESCE(p.cost_price, p.buy_price, 0)
  FROM jsonb_array_elements(new_items) x JOIN public.products p ON p.id = (x ->> 'product_id')::UUID
  WHERE ii.invoice_id = inv.id AND ii.product_id = (x ->> 'product_id')::UUID;
  DELETE FROM public.invoice_items WHERE invoice_id = inv.id AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(new_items) x WHERE (x ->> 'product_id')::UUID = invoice_items.product_id);
  INSERT INTO public.invoice_items(invoice_id, product_id, quantity, price, cost_price)
  SELECT inv.id, p.id, (x ->> 'quantity')::NUMERIC, COALESCE((x ->> 'price')::NUMERIC, 0), COALESCE(p.cost_price, p.buy_price, 0)
  FROM jsonb_array_elements(new_items) x JOIN public.products p ON p.id = (x ->> 'product_id')::UUID
  WHERE NOT EXISTS (SELECT 1 FROM public.invoice_items WHERE invoice_id = inv.id AND product_id = p.id);
  UPDATE public.invoices SET customer_name = COALESCE(p_payload ->> 'customer_name', customer_name), customer_phone = COALESCE(p_payload ->> 'customer_phone', customer_phone), customer_type = COALESCE(p_payload ->> 'customer_type', customer_type), notes = COALESCE(p_payload ->> 'notes', notes), subtotal_amount = new_subtotal, discount_amount = new_discount, discount_mode = COALESCE(p_payload ->> 'discount_mode', discount_mode), shipping_amount = new_shipping, total_amount = new_total, payment_type = new_payment_type, remaining_debt = new_debt WHERE id = inv.id;
  IF inv.customer_id IS NOT NULL THEN UPDATE public.customers SET balance = COALESCE(balance, 0) - old_debt + new_debt WHERE id = inv.customer_id; END IF;
  IF inv.treasury_id IS NOT NULL THEN
    UPDATE public.treasuries SET balance = COALESCE(balance, 0)
      - CASE WHEN COALESCE(inv.payment_type, 'cash') IN ('cash', 'نقدي') THEN COALESCE(inv.total_amount, 0) ELSE 0 END
      + CASE WHEN COALESCE(new_payment_type, 'cash') IN ('cash', 'نقدي') THEN new_total ELSE 0 END
    WHERE id = inv.treasury_id;
  END IF;
  RETURN (SELECT to_jsonb(i) FROM public.invoices i WHERE i.id = inv.id);
END $$;

-- Cash closings: the database stamps who closed and the difference; only managers rewrite a saved closing.
CREATE OR REPLACE FUNCTION public.stamp_cash_closing()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF auth.uid() IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NOT public.is_manager_or_above() THEN RAISE EXCEPTION 'only a manager can edit a saved closing' USING ERRCODE = '42501'; END IF;
    NEW.user_id := OLD.user_id; NEW.employee_name := OLD.employee_name; NEW.created_at := OLD.created_at;
  ELSE
    NEW.user_id := auth.uid();
    NEW.employee_name := COALESCE((SELECT NULLIF(full_name, '') FROM public.user_profiles WHERE id = auth.uid()),
      (SELECT email FROM auth.users WHERE id = auth.uid()), 'مستخدم');
  END IF;
  NEW.difference := COALESCE(NEW.actual_balance, 0) - COALESCE(NEW.expected_balance, 0);
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION public.stamp_cash_closing() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS stamp_cash_closing ON public.cash_closings;
CREATE TRIGGER stamp_cash_closing BEFORE INSERT OR UPDATE ON public.cash_closings FOR EACH ROW EXECUTE FUNCTION public.stamp_cash_closing();
