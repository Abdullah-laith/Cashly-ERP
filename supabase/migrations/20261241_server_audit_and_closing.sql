-- Security audit follow-up (2026-12-13): the database writes the audit trail, computes the drawer's
-- expected cash at closing, and recomputes edited invoice subtotals from the stored line prices.

-- Audit trail written by the database, so skipping the browser call no longer hides an action.
CREATE OR REPLACE FUNCTION public.audit_row_change()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $$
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
    act := CASE TG_TABLE_NAME WHEN 'vouchers' THEN 'delete_voucher' WHEN 'expenses' THEN 'delete_voucher' WHEN 'product_warehouse_stock' THEN NULL ELSE 'permanent_delete' END;
  ELSIF TG_OP = 'UPDATE' AND o ? 'deleted_at' AND (o ->> 'deleted_at') IS NULL AND (n ->> 'deleted_at') IS NOT NULL THEN
    act := CASE TG_TABLE_NAME WHEN 'invoices' THEN 'delete_invoice' WHEN 'customers' THEN 'delete_customer' WHEN 'products' THEN 'delete_product' WHEN 'purchases' THEN 'delete_purchase' ELSE 'delete_record' END;
  ELSIF TG_OP = 'UPDATE' AND (o ->> 'deleted_at') IS NOT NULL AND (n ->> 'deleted_at') IS NULL THEN
    act := 'restore_deleted';
  ELSIF TG_TABLE_NAME = 'invoices' THEN
    IF TG_OP = 'INSERT' THEN act := 'create_sale';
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
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['invoices', 'products', 'customers', 'suppliers', 'product_warehouse_stock', 'vouchers', 'expenses', 'purchases'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS zz_audit_row_change ON public.%I', t);
    EXECUTE format('CREATE TRIGGER zz_audit_row_change AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.audit_row_change()', t);
  END LOOP;
END $$;

-- Transfers run inside a SECURITY DEFINER RPC, so they log themselves.
CREATE OR REPLACE FUNCTION public.transfer_stock(product_id_param uuid, from_warehouse_id_param uuid, to_warehouse_id_param uuid, quantity_param numeric, notes_param text DEFAULT NULL::text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  org uuid := public.get_my_org_id();
  src public.product_warehouse_stock;
BEGIN
  IF auth.uid() IS NULL OR org IS NULL THEN RAISE EXCEPTION 'يجب تسجيل الدخول أولاً'; END IF;
  IF NOT public.has_staff_permission('manage_inventory') THEN RAISE EXCEPTION 'ليس لديك صلاحية لهذه العملية' USING ERRCODE = '42501'; END IF;
  IF quantity_param IS NULL OR quantity_param <= 0 THEN RAISE EXCEPTION 'الكمية يجب أن تكون أكبر من صفر'; END IF;
  IF from_warehouse_id_param = to_warehouse_id_param THEN RAISE EXCEPTION 'اختر مخزنين مختلفين'; END IF;
  IF (SELECT count(*) FROM public.warehouses w WHERE w.id IN (from_warehouse_id_param, to_warehouse_id_param)
        AND w.organization_id = org AND w.deleted_at IS NULL) <> 2
     OR NOT EXISTS (SELECT 1 FROM public.products p WHERE p.id = product_id_param AND p.organization_id = org) THEN
    RAISE EXCEPTION 'المنتج أو المخزن غير موجود';
  END IF;

  SELECT * INTO src FROM public.product_warehouse_stock
  WHERE product_id = product_id_param AND warehouse_id = from_warehouse_id_param AND organization_id = org FOR UPDATE;
  IF NOT FOUND OR src.quantity < quantity_param THEN RAISE EXCEPTION 'الكمية في المخزن المصدر غير كافية'; END IF;

  UPDATE public.product_warehouse_stock SET quantity = quantity - quantity_param
  WHERE product_id = product_id_param AND warehouse_id = from_warehouse_id_param;

  INSERT INTO public.product_warehouse_stock (product_id, warehouse_id, quantity, avg_cost, user_id, organization_id)
  VALUES (product_id_param, to_warehouse_id_param, quantity_param, COALESCE(src.avg_cost, 0), auth.uid(), org)
  ON CONFLICT (product_id, warehouse_id) DO UPDATE SET
    avg_cost = CASE WHEN GREATEST(public.product_warehouse_stock.quantity, 0) + EXCLUDED.quantity > 0
      THEN (GREATEST(public.product_warehouse_stock.quantity, 0) * COALESCE(public.product_warehouse_stock.avg_cost, 0)
            + EXCLUDED.quantity * EXCLUDED.avg_cost) / (GREATEST(public.product_warehouse_stock.quantity, 0) + EXCLUDED.quantity)
      ELSE EXCLUDED.avg_cost END,
    quantity = public.product_warehouse_stock.quantity + EXCLUDED.quantity;

  UPDATE public.products p SET quantity = COALESCE((SELECT SUM(s.quantity) FROM public.product_warehouse_stock s WHERE s.product_id = p.id), 0)
  WHERE p.id = product_id_param;

  INSERT INTO public.audit_logs (action, entity_type, entity_id, details)
  VALUES ('stock_transfer', 'product', product_id_param::text, jsonb_strip_nulls(jsonb_build_object(
    'product', (SELECT name FROM public.products WHERE id = product_id_param), 'quantity', quantity_param,
    'from', (SELECT name FROM public.warehouses WHERE id = from_warehouse_id_param),
    'to', (SELECT name FROM public.warehouses WHERE id = to_warehouse_id_param))));

  RETURN jsonb_build_object('product_id', product_id_param, 'from', from_warehouse_id_param, 'to', to_warehouse_id_param, 'quantity', quantity_param);
END $$;

-- Expected drawer cash for today (Baghdad day), same rules as lib/cash-drawer.ts loadDrawerReport.
CREATE OR REPLACE FUNCTION public.drawer_expected_cash(p_org uuid)
RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  WITH day AS (SELECT (date_trunc('day', now() AT TIME ZONE 'Asia/Baghdad') AT TIME ZONE 'Asia/Baghdad') AS start),
  drawer_invoices AS (
    SELECT i.* FROM public.invoices i
    WHERE i.organization_id = p_org AND i.deleted_at IS NULL AND i.payment_type = 'cash' AND COALESCE(i.payment_method, '') IN ('', 'cash')),
  cash_vouchers AS (
    SELECT v.type, v.amount FROM public.vouchers v, day
    WHERE v.organization_id = p_org AND v.created_at >= day.start
      AND (NULLIF(trim(v.payment_method), '') IS NULL OR trim(v.payment_method) IN ('نقداً', 'نقدي', 'نقدا', 'cash')))
  SELECT
      COALESCE((SELECT c.actual_balance FROM public.cash_closings c, day WHERE c.organization_id = p_org AND c.created_at < day.start ORDER BY c.created_at DESC LIMIT 1), 0)
    + COALESCE((SELECT SUM(COALESCE(i.total_amount, 0) + COALESCE(i.refunded_amount, 0)) FROM drawer_invoices i, day WHERE i.created_at >= day.start), 0)
    - COALESCE((SELECT SUM(COALESCE(i.total_amount, 0)) FROM drawer_invoices i, day WHERE i.status = 'returned' AND i.returned_at >= day.start), 0)
    + COALESCE((SELECT SUM(v.amount) FROM cash_vouchers v WHERE v.type = 'receipt'), 0)
    - COALESCE((SELECT SUM(v.amount) FROM cash_vouchers v WHERE v.type IN ('refund', 'expense', 'supplier_payment')), 0)
    - COALESCE((SELECT SUM(e.amount) FROM public.expenses e, day WHERE e.organization_id = p_org AND e.created_at >= day.start), 0)
    - COALESCE((SELECT SUM(p.total_cost) FROM public.purchases p, day WHERE p.organization_id = p_org AND p.payment_type = 'cash'
        AND p.money_applied AND p.deleted_at IS NULL AND p.created_at >= day.start), 0)
$$;
REVOKE EXECUTE ON FUNCTION public.drawer_expected_cash(uuid) FROM PUBLIC, anon, authenticated;

-- Cash closings: the database stamps who closed, the expected cash and the difference; only managers rewrite a saved closing.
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
    NEW.expected_balance := public.drawer_expected_cash(COALESCE(NEW.organization_id, public.get_my_org_id()));
  END IF;
  NEW.difference := COALESCE(NEW.actual_balance, 0) - COALESCE(NEW.expected_balance, 0);
  RETURN NEW;
END $$;

-- Invoice edits: subtotal comes from the stored line prices (new lines use the product price), not from the client.
CREATE OR REPLACE FUNCTION public.edit_invoice_atomic__impl(p_invoice_id uuid, p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  uid UUID := auth.uid(); org UUID := public.get_my_org_id();
  inv public.invoices; item JSONB; old_item RECORD; new_qty NUMERIC; delta NUMERIC; new_items JSONB := COALESCE(p_payload -> 'items', '[]'::JSONB);
  new_subtotal NUMERIC; new_discount NUMERIC := COALESCE((p_payload ->> 'discount_amount')::NUMERIC, 0); new_shipping NUMERIC := COALESCE((p_payload ->> 'shipping_amount')::NUMERIC, 0); new_total NUMERIC;
  old_debt NUMERIC; new_debt NUMERIC; new_payment_type TEXT; new_discount_mode TEXT;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'يجب تسجيل الدخول أولاً'; END IF;
  SELECT * INTO inv FROM public.invoices WHERE id = p_invoice_id AND deleted_at IS NULL AND COALESCE(status, 'completed') <> 'returned' AND cashly_tenant_match(organization_id, user_id, org, uid) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'الفاتورة غير موجودة أو مرتجعة أو محذوفة'; END IF;
  IF jsonb_array_length(new_items) = 0 THEN RAISE EXCEPTION 'يجب أن تحتوي الفاتورة على صنف واحد على الأقل'; END IF;
  new_payment_type := COALESCE(p_payload ->> 'payment_type', inv.payment_type);
  new_discount_mode := COALESCE(p_payload ->> 'discount_mode', inv.discount_mode);
  SELECT COALESCE(SUM((x ->> 'quantity')::NUMERIC * COALESCE(ii.price, p.sell_price, 0)), 0) INTO new_subtotal
  FROM jsonb_array_elements(new_items) x
  JOIN public.products p ON p.id = (x ->> 'product_id')::UUID
  LEFT JOIN public.invoice_items ii ON ii.invoice_id = inv.id AND ii.product_id = p.id;
  IF new_discount < 0 OR new_shipping < 0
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
  old_debt := COALESCE(inv.remaining_debt, 0); new_debt := CASE WHEN new_payment_type IN ('credit', 'آجل') THEN new_total ELSE 0 END;
  UPDATE public.invoice_items ii
  SET quantity = (x ->> 'quantity')::NUMERIC, cost_price = COALESCE(p.cost_price, p.buy_price, 0)
  FROM jsonb_array_elements(new_items) x JOIN public.products p ON p.id = (x ->> 'product_id')::UUID
  WHERE ii.invoice_id = inv.id AND ii.product_id = (x ->> 'product_id')::UUID;
  DELETE FROM public.invoice_items WHERE invoice_id = inv.id AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(new_items) x WHERE (x ->> 'product_id')::UUID = invoice_items.product_id);
  INSERT INTO public.invoice_items(invoice_id, product_id, quantity, price, cost_price)
  SELECT inv.id, p.id, (x ->> 'quantity')::NUMERIC, COALESCE(p.sell_price, 0), COALESCE(p.cost_price, p.buy_price, 0)
  FROM jsonb_array_elements(new_items) x JOIN public.products p ON p.id = (x ->> 'product_id')::UUID
  WHERE NOT EXISTS (SELECT 1 FROM public.invoice_items WHERE invoice_id = inv.id AND product_id = p.id);
  UPDATE public.invoices SET customer_name = COALESCE(p_payload ->> 'customer_name', customer_name), customer_phone = COALESCE(p_payload ->> 'customer_phone', customer_phone), customer_type = COALESCE(p_payload ->> 'customer_type', customer_type), notes = COALESCE(p_payload ->> 'notes', notes), subtotal_amount = new_subtotal, discount_amount = new_discount, discount_mode = new_discount_mode, shipping_amount = new_shipping, total_amount = new_total, payment_type = new_payment_type, remaining_debt = new_debt WHERE id = inv.id;
  IF inv.customer_id IS NOT NULL THEN UPDATE public.customers SET balance = COALESCE(balance, 0) - old_debt + new_debt WHERE id = inv.customer_id; END IF;
  IF inv.treasury_id IS NOT NULL THEN
    UPDATE public.treasuries SET balance = COALESCE(balance, 0)
      - CASE WHEN COALESCE(inv.payment_type, 'cash') IN ('cash', 'نقدي') THEN COALESCE(inv.total_amount, 0) ELSE 0 END
      + CASE WHEN COALESCE(new_payment_type, 'cash') IN ('cash', 'نقدي') THEN new_total ELSE 0 END
    WHERE id = inv.treasury_id;
  END IF;
  RETURN (SELECT to_jsonb(i) FROM public.invoices i WHERE i.id = inv.id);
END $$;
