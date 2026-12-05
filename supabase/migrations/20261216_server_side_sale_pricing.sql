-- Cashly: server-side sale pricing (security audit item #12). Safe to re-run.
-- REQUIRES 20261214_staff_permissions_rls.sql first (it creates create_sale_atomic__impl).
--
-- Before: create_sale_atomic stored line prices, subtotal, discount and total exactly as the browser sent
-- them, so anyone with pos_sell could sell at any price or give any discount from the console.
-- After (in the permission wrapper, the sale body is untouched):
--  * each line price must be >= the product's lowest list price (sell / wholesale) unless the user has
--    apply_discounts; raising a price is always allowed;
--  * subtotal / total are recomputed here from the lines; the browser's numbers are ignored;
--  * a discount needs apply_discounts and can't exceed the subtotal; shipping can't be negative.

DO $$ BEGIN
  IF to_regprocedure('public.create_sale_atomic__impl(jsonb)') IS NULL THEN
    RAISE EXCEPTION 'Run 20261214_staff_permissions_rls.sql before this file';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.create_sale_atomic(p_payload JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  can_discount BOOLEAN := public.has_staff_permission('apply_discounts');
  org UUID := public.get_my_org_id();
  line JSONB; lines JSONB := '[]'::JSONB;
  qty NUMERIC; price NUMERIC; floor_price NUMERIC; product_name TEXT;
  subtotal NUMERIC := 0;
  discount NUMERIC := COALESCE((p_payload ->> 'discount_amount')::NUMERIC, 0);
  shipping NUMERIC := COALESCE((p_payload ->> 'shipping_amount')::NUMERIC, 0);
  total NUMERIC; received NUMERIC;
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

  RETURN public.create_sale_atomic__impl(p_payload || jsonb_build_object(
    'items', lines,
    'subtotal_amount', subtotal,
    'discount_amount', discount,
    'shipping_amount', shipping,
    'total_amount', total,
    'received_amount', received
  ));
END $$;

REVOKE ALL ON FUNCTION public.create_sale_atomic(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_sale_atomic(JSONB) TO authenticated;
NOTIFY pgrst, 'reload schema';

-- Self-check (as a cashier without apply_discounts):
--   SELECT create_sale_atomic('{"warehouse_id":"<wh>","items":[{"product_id":"<p>","quantity":1,"price":1}]}');
--   -> ERROR 'لا يمكنك البيع بأقل من سعر المنتج'
--   Same call with the real price but "total_amount": 1 -> invoice saved with the real total.
