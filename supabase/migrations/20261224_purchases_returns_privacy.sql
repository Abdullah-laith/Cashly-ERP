-- Cashly: last open items from QA_AUDIT_REPORT.md. Safe to re-run. Applied after 20261223.
--  1) Purchases are paid in cash (out of the cash box) or on credit (supplier debt), and are linked to a supplier.
--     Paying a supplier later is a 'supplier_payment' voucher: it lowers the supplier debt and the cash box,
--     and is not an operating expense (the goods' cost reaches profit through COGS when they are sold).
--  2) Partial returns: return some quantities of an invoice. The refund first reduces the open debt; any money
--     already paid is refunded with a 'refund' voucher (out of the cash box only for drawer-cash sales).
--  3) Staff without cost permissions can no longer read product_warehouse_stock.avg_cost, and no API role can read
--     treasuries.balance (nothing in the app reads it; balances are moved only by SECURITY DEFINER code).

-- ============================================================ shared: voucher kinds and their cash effect
ALTER TABLE public.vouchers DROP CONSTRAINT IF EXISTS vouchers_type_check;
ALTER TABLE public.vouchers ADD CONSTRAINT vouchers_type_check CHECK (type IN ('expense', 'receipt', 'refund', 'supplier_payment'));

CREATE OR REPLACE FUNCTION public.voucher_cash_sign(p_type TEXT, p_method TEXT)
RETURNS INTEGER LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN COALESCE(NULLIF(trim(p_method), ''), 'نقداً') NOT IN ('نقداً', 'نقدي', 'نقدا', 'cash') THEN 0
    WHEN p_type = 'receipt' THEN 1
    WHEN p_type IN ('expense', 'refund', 'supplier_payment') THEN -1
    ELSE 0 END
$$;

-- Cash box + supplier debt follow every voucher (insert / edit / delete).
CREATE OR REPLACE FUNCTION public.vouchers_apply_treasury()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    IF OLD.treasury_id IS NOT NULL THEN
      UPDATE public.treasuries t SET balance = COALESCE(t.balance, 0) - public.voucher_cash_sign(OLD.type, OLD.payment_method) * COALESCE(OLD.amount, 0)
      WHERE t.id = OLD.treasury_id AND public.voucher_cash_sign(OLD.type, OLD.payment_method) <> 0
        AND ((OLD.organization_id IS NOT NULL AND t.organization_id = OLD.organization_id) OR (OLD.organization_id IS NULL AND t.organization_id IS NULL AND t.user_id = OLD.user_id));
    END IF;
    IF OLD.type = 'supplier_payment' AND OLD.account_id IS NOT NULL THEN
      UPDATE public.suppliers s SET balance = COALESCE(s.balance, 0) + COALESCE(OLD.amount, 0)
      WHERE s.id = OLD.account_id AND ((OLD.organization_id IS NOT NULL AND s.organization_id = OLD.organization_id) OR (OLD.organization_id IS NULL AND s.organization_id IS NULL AND s.user_id = OLD.user_id));
    END IF;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    IF NEW.treasury_id IS NOT NULL THEN
      UPDATE public.treasuries t SET balance = COALESCE(t.balance, 0) + public.voucher_cash_sign(NEW.type, NEW.payment_method) * COALESCE(NEW.amount, 0)
      WHERE t.id = NEW.treasury_id AND public.voucher_cash_sign(NEW.type, NEW.payment_method) <> 0
        AND ((NEW.organization_id IS NOT NULL AND t.organization_id = NEW.organization_id) OR (NEW.organization_id IS NULL AND t.organization_id IS NULL AND t.user_id = NEW.user_id));
    END IF;
    IF NEW.type = 'supplier_payment' AND NEW.account_id IS NOT NULL THEN
      UPDATE public.suppliers s SET balance = COALESCE(s.balance, 0) - COALESCE(NEW.amount, 0)
      WHERE s.id = NEW.account_id AND ((NEW.organization_id IS NOT NULL AND s.organization_id = NEW.organization_id) OR (NEW.organization_id IS NULL AND s.organization_id IS NULL AND s.user_id = NEW.user_id));
    END IF;
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS vouchers_apply_treasury ON public.vouchers;
CREATE TRIGGER vouchers_apply_treasury AFTER INSERT OR UPDATE OF amount, type, payment_method, treasury_id, account_id OR DELETE ON public.vouchers
  FOR EACH ROW EXECUTE FUNCTION public.vouchers_apply_treasury();

-- ============================================================ 1) purchases: cash / credit + supplier
ALTER TABLE public.purchases
  ADD COLUMN IF NOT EXISTS payment_type TEXT NOT NULL DEFAULT 'cash',
  ADD COLUMN IF NOT EXISTS supplier_id UUID REFERENCES public.suppliers(id),
  ADD COLUMN IF NOT EXISTS treasury_id UUID REFERENCES public.treasuries(id),
  -- TRUE once this purchase moved money; older rows never did, so deleting them must not refund anything.
  ADD COLUMN IF NOT EXISTS money_applied BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE public.purchases DROP CONSTRAINT IF EXISTS purchases_payment_type_check;
ALTER TABLE public.purchases ADD CONSTRAINT purchases_payment_type_check CHECK (payment_type IN ('cash', 'credit'));

-- direction +1 applies the purchase (cash out of the box / debt to the supplier), -1 reverses it.
CREATE OR REPLACE FUNCTION public.purchase_move_money(p public.purchases, direction INTEGER)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF p.payment_type = 'cash' AND p.treasury_id IS NOT NULL THEN
    UPDATE public.treasuries SET balance = COALESCE(balance, 0) - direction * COALESCE(p.total_cost, 0)
    WHERE id = p.treasury_id AND organization_id IS NOT DISTINCT FROM p.organization_id;
  ELSIF p.payment_type = 'credit' AND p.supplier_id IS NOT NULL THEN
    UPDATE public.suppliers SET balance = COALESCE(balance, 0) + direction * COALESCE(p.total_cost, 0)
    WHERE id = p.supplier_id AND organization_id IS NOT DISTINCT FROM p.organization_id;
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.purchase_move_money(public.purchases, INTEGER) FROM PUBLIC, anon, authenticated;

-- Soft delete (trash), restore and permanent delete keep the cash box / supplier debt right.
CREATE OR REPLACE FUNCTION public.purchases_money_trigger()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.money_applied THEN
    IF OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL THEN PERFORM public.purchase_move_money(OLD, -1);
    ELSIF OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL THEN PERFORM public.purchase_move_money(NEW, 1);
    END IF;
  ELSIF TG_OP = 'DELETE' AND OLD.money_applied AND OLD.deleted_at IS NULL THEN
    PERFORM public.purchase_move_money(OLD, -1);
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.purchases_money_trigger() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS purchases_money ON public.purchases;
CREATE TRIGGER purchases_money AFTER UPDATE OF deleted_at OR DELETE ON public.purchases
  FOR EACH ROW EXECUTE FUNCTION public.purchases_money_trigger();

-- SECURITY DEFINER (it reads avg_cost, hidden below) with the permission and tenant checks RLS used to do.
DROP FUNCTION IF EXISTS public.create_purchase_with_stock(TEXT, UUID, TEXT, UUID, NUMERIC, NUMERIC, NUMERIC);
CREATE OR REPLACE FUNCTION public.create_purchase_with_stock(
  supplier_name_param TEXT, product_id_param UUID, product_name_param TEXT, warehouse_id_param UUID,
  quantity_param NUMERIC, unit_cost_param NUMERIC, total_cost_param NUMERIC, payment_type_param TEXT DEFAULT 'cash'
) RETURNS public.purchases LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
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

  -- supplier: reuse by name inside the store, create it otherwise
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
    -- weighted-average cost over all warehouses, taken before this purchase is added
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

  INSERT INTO public.purchases (supplier_name, supplier_id, product_id, product_name, warehouse_id, quantity, unit_cost, total_cost,
                                payment_type, treasury_id, money_applied, user_id, organization_id)
  VALUES (trim(supplier_name_param), supplier_id_value, product_id_param, product_name_param, warehouse_id_param, quantity_param, unit_cost_param, total_cost_param,
          payment_type_param, treasury_id_value, TRUE, owner_id, org_id)
  RETURNING * INTO purchase_row;
  PERFORM public.purchase_move_money(purchase_row, 1);
  RETURN purchase_row;
END $$;
REVOKE ALL ON FUNCTION public.create_purchase_with_stock(TEXT, UUID, TEXT, UUID, NUMERIC, NUMERIC, NUMERIC, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_purchase_with_stock(TEXT, UUID, TEXT, UUID, NUMERIC, NUMERIC, NUMERIC, TEXT) TO authenticated;

-- ============================================================ 2) partial returns
ALTER TABLE public.invoices ADD COLUMN IF NOT EXISTS refunded_amount NUMERIC NOT NULL DEFAULT 0;

-- p_items: [{"item_id": "<invoice_items.id>", "quantity": 2}, ...]. Returning every unit goes through the full return.
CREATE OR REPLACE FUNCTION public.return_invoice_items_atomic(p_invoice_id UUID, p_items JSONB, p_reason TEXT, p_restore_stock BOOLEAN)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  owner_id UUID := auth.uid(); org_id UUID := public.get_my_org_id();
  inv public.invoices; line RECORD; req JSONB; qty INTEGER;
  gross NUMERIC := 0; goods NUMERIC; discount_value NUMERIC; ratio NUMERIC; net NUMERIC;
  debt_cut NUMERIC; refund NUMERIC; summary TEXT := ''; remaining_units INTEGER;
  in_drawer BOOLEAN;
BEGIN
  IF owner_id IS NULL THEN RAISE EXCEPTION 'يجب تسجيل الدخول أولاً'; END IF;
  IF NOT (public.is_manager_or_above() OR public.has_staff_permission('manage_returns')) THEN RAISE EXCEPTION 'ليس لديك صلاحية لهذه العملية' USING ERRCODE = '42501'; END IF;
  SELECT i.* INTO inv FROM public.invoices i WHERE i.id = p_invoice_id AND i.deleted_at IS NULL
    AND ((org_id IS NOT NULL AND i.organization_id = org_id) OR (i.organization_id IS NULL AND i.user_id = owner_id)) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'الفاتورة غير موجودة أو لا تملك صلاحية الوصول إليها'; END IF;
  IF inv.status = 'returned' THEN RAISE EXCEPTION 'الفاتورة مرتجعة مسبقاً'; END IF;
  IF p_restore_stock AND inv.warehouse_id IS NULL THEN RAISE EXCEPTION 'مخزن الفاتورة غير موجود'; END IF;
  IF jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN RAISE EXCEPTION 'اختر الكميات المراد إرجاعها'; END IF;

  -- validate first, so a bad line changes nothing
  FOR req IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    qty := (req ->> 'quantity')::INTEGER;
    SELECT it.* INTO line FROM public.invoice_items it WHERE it.id = (req ->> 'item_id')::UUID AND it.invoice_id = inv.id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'بند غير موجود في هذه الفاتورة'; END IF;
    IF qty IS NULL OR qty <= 0 OR qty > line.quantity THEN RAISE EXCEPTION 'كمية الإرجاع غير صحيحة'; END IF;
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

  -- the invoice discount applies to returned goods in the same proportion
  goods := COALESCE(NULLIF(inv.subtotal_amount, 0), COALESCE(inv.total_amount, 0) - COALESCE(inv.shipping_amount, 0));
  discount_value := CASE WHEN inv.discount_mode = 'percent' THEN goods * COALESCE(inv.discount_amount, 0) / 100 ELSE COALESCE(inv.discount_amount, 0) END;
  ratio := CASE WHEN goods > 0 THEN GREATEST(goods - discount_value, 0) / goods ELSE 1 END;
  net := round(gross * ratio, 2);
  debt_cut := LEAST(GREATEST(COALESCE(inv.remaining_debt, 0), 0), net);
  refund := net - debt_cut;

  UPDATE public.invoices SET
    subtotal_amount = GREATEST(COALESCE(subtotal_amount, 0) - gross, 0),
    discount_amount = CASE WHEN discount_mode = 'percent' THEN discount_amount ELSE GREATEST(COALESCE(discount_amount, 0) - (gross - net), 0) END,
    total_amount = GREATEST(COALESCE(total_amount, 0) - net, 0),
    remaining_debt = GREATEST(COALESCE(remaining_debt, 0) - debt_cut, 0),
    refunded_amount = COALESCE(refunded_amount, 0) + refund,
    return_note = concat_ws(' | ', NULLIF(return_note, ''), 'إرجاع جزئي: ' || summary || COALESCE(' — ' || NULLIF(trim(p_reason), ''), ''))
  WHERE id = inv.id;
  IF inv.customer_id IS NOT NULL AND debt_cut > 0 THEN UPDATE public.customers SET balance = COALESCE(balance, 0) - debt_cut WHERE id = inv.customer_id; END IF;

  IF refund > 0 THEN
    -- drawer cash comes back out of the cash box (voucher trigger); other methods are recorded without touching it
    in_drawer := inv.payment_type IN ('cash', 'نقدي') AND (inv.payment_method IS NULL OR inv.payment_method = 'cash');
    INSERT INTO public.vouchers (type, amount, treasury_id, account_id, category, description, payment_method, transaction_date, user_id, organization_id)
    VALUES ('refund', refund, CASE WHEN in_drawer THEN inv.treasury_id END, inv.customer_id, 'مرتجع جزئي',
            'مرتجع جزئي من الفاتورة ' || COALESCE(inv.invoice_number, ''), CASE WHEN in_drawer THEN 'نقداً' ELSE COALESCE(inv.payment_method, 'بطاقة') END,
            CURRENT_DATE, owner_id, COALESCE(inv.organization_id, org_id));
  END IF;

  SELECT * INTO inv FROM public.invoices WHERE id = p_invoice_id;
  RETURN to_jsonb(inv) || jsonb_build_object('returned_value', net, 'debt_reduced', debt_cut, 'refunded', refund);
END $$;
REVOKE ALL ON FUNCTION public.return_invoice_items_atomic(UUID, JSONB, TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.return_invoice_items_atomic(UUID, JSONB, TEXT, BOOLEAN) TO authenticated;

-- ============================================================ 3) hide average cost and cash box balance
CREATE OR REPLACE FUNCTION public.stock_avg_cost(p_product_id UUID, p_warehouse_id UUID)
RETURNS NUMERIC LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT s.avg_cost FROM public.product_warehouse_stock s
  WHERE s.product_id = p_product_id AND s.warehouse_id = p_warehouse_id AND public.is_my_account_active()
    AND (s.organization_id = public.get_my_org_id() OR (s.organization_id IS NULL AND s.user_id = auth.uid()))
    AND (public.has_staff_permission('view_cost_prices') OR public.has_staff_permission('view_reports')
         OR public.has_staff_permission('view_dashboard_profits') OR public.has_staff_permission('manage_purchases'))
$$;
REVOKE ALL ON FUNCTION public.stock_avg_cost(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.stock_avg_cost(UUID, UUID) TO authenticated;

CREATE OR REPLACE VIEW public.product_warehouse_stock_costed WITH (security_invoker = true, security_barrier = true) AS
  SELECT s.product_id, s.warehouse_id, s.quantity, public.stock_avg_cost(s.product_id, s.warehouse_id) AS avg_cost,
         s.user_id, s.organization_id, s.created_at
  FROM public.product_warehouse_stock s;
GRANT SELECT ON public.product_warehouse_stock_costed TO authenticated;

REVOKE SELECT ON public.product_warehouse_stock FROM anon, authenticated;
GRANT SELECT (product_id, warehouse_id, quantity, user_id, organization_id, created_at) ON public.product_warehouse_stock TO authenticated;
REVOKE SELECT ON public.treasuries FROM anon, authenticated;
GRANT SELECT (id, name, currency, user_id, organization_id, is_default, created_at) ON public.treasuries TO authenticated;

NOTIFY pgrst, 'reload schema';

-- Clients can no longer read avg_cost, so they stop writing it (an upsert that sets it needs SELECT on it);
-- a new stock row starts at the product's cost.
CREATE OR REPLACE FUNCTION public.stock_default_avg_cost()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF COALESCE(NEW.avg_cost, 0) = 0 THEN
    SELECT COALESCE(x.cost_price, x.buy_price, 0) INTO NEW.avg_cost FROM public.products x WHERE x.id = NEW.product_id;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.stock_default_avg_cost() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS stock_default_avg_cost ON public.product_warehouse_stock;
CREATE TRIGGER stock_default_avg_cost BEFORE INSERT ON public.product_warehouse_stock FOR EACH ROW EXECUTE FUNCTION public.stock_default_avg_cost();
