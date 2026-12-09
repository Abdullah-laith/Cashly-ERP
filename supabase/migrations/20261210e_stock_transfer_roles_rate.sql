-- 1. Restore stock transfer (the inventory page calls it; the live function was missing).
--    Org-scoped, needs manage_inventory, carries weighted average cost to the destination.
CREATE OR REPLACE FUNCTION public.transfer_stock(
  product_id_param uuid, from_warehouse_id_param uuid, to_warehouse_id_param uuid,
  quantity_param numeric, notes_param text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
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

  RETURN jsonb_build_object('product_id', product_id_param, 'from', from_warehouse_id_param, 'to', to_warehouse_id_param, 'quantity', quantity_param);
END $function$;
REVOKE EXECUTE ON FUNCTION public.transfer_stock(uuid, uuid, uuid, numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.transfer_stock(uuid, uuid, uuid, numeric, text) TO authenticated;

-- 2. Legacy role tables: any signed-in user could write every row. Read-only now.
DROP POLICY IF EXISTS "authenticated all" ON public.roles;
DROP POLICY IF EXISTS "authenticated all" ON public.user_roles;
DROP POLICY IF EXISTS roles_read ON public.roles;
CREATE POLICY roles_read ON public.roles FOR SELECT TO authenticated USING (true);
REVOKE INSERT, UPDATE, DELETE ON public.roles, public.user_roles FROM authenticated, anon;

-- 3. Exchange rate: cashiers set the daily rate at the POS by design, but only sellers or
--    settings managers may, and without manage_settings a change is capped at ±20%.
CREATE OR REPLACE FUNCTION public.set_exchange_rate(p_rate numeric)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE
  org uuid := public.get_my_org_id();
  current_rate numeric;
BEGIN
  IF org IS NULL THEN RAISE EXCEPTION 'لا يوجد متجر مرتبط بالحساب'; END IF;
  IF coalesce(p_rate, 0) <= 0 THEN RAISE EXCEPTION 'سعر صرف غير صالح'; END IF;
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
