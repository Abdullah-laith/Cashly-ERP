-- Debt-center actions: preserve invoice history while cancelling or editing open debt.
ALTER TABLE IF EXISTS public.invoices
  ADD COLUMN IF NOT EXISTS debt_cancelled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS debt_cancellation_reason TEXT;

CREATE OR REPLACE FUNCTION public.cancel_debt_invoice_atomic(
  p_invoice_id UUID,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  uid UUID := auth.uid();
  org UUID := NULLIF(auth.jwt() ->> 'organization_id', '')::UUID;
  inv public.invoices;
  remaining NUMERIC;
  customer_balance NUMERIC;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'يجب تسجيل الدخول أولاً'; END IF;
  IF org IS NULL THEN SELECT organization_id INTO org FROM public.user_profiles WHERE id = uid; END IF;

  SELECT * INTO inv
  FROM public.invoices
  WHERE id = p_invoice_id
    AND deleted_at IS NULL
    AND COALESCE(status, 'completed') <> 'returned'
    AND ((org IS NOT NULL AND organization_id = org) OR (organization_id IS NULL AND user_id = uid))
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'الفاتورة غير موجودة أو لا تملك صلاحية تعديلها'; END IF;

  remaining := GREATEST(COALESCE(inv.remaining_debt, 0), 0);
  IF remaining <= 0 THEN RAISE EXCEPTION 'الدين ملغى أو مسدد مسبقاً'; END IF;

  UPDATE public.invoices
  SET remaining_debt = 0,
      payment_status = 'cancelled',
      debt_cancelled_at = NOW(),
      debt_cancellation_reason = NULLIF(trim(p_reason), '')
  WHERE id = inv.id;

  IF inv.customer_id IS NOT NULL THEN
    SELECT COALESCE(SUM(GREATEST(COALESCE(i.remaining_debt, 0), 0)), 0)
    INTO customer_balance
    FROM public.invoices i
    WHERE i.customer_id = inv.customer_id
      AND i.deleted_at IS NULL
      AND COALESCE(i.status, 'completed') <> 'returned';
    UPDATE public.customers SET balance = customer_balance, last_invoice_date = NOW() WHERE id = inv.customer_id;
  ELSE
    customer_balance := 0;
  END IF;

  RETURN jsonb_build_object(
    'invoice_id', inv.id,
    'previous_remaining_debt', remaining,
    'remaining_debt', 0,
    'payment_status', 'cancelled',
    'customer_balance', customer_balance
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.edit_debt_invoice_atomic(
  p_invoice_id UUID,
  p_payload JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  uid UUID := auth.uid();
  org UUID := NULLIF(auth.jwt() ->> 'organization_id', '')::UUID;
  inv public.invoices;
  old_total NUMERIC;
  old_remaining NUMERIC;
  paid_before NUMERIC;
  new_total NUMERIC;
  new_remaining NUMERIC;
  customer_balance NUMERIC;
  payment_type_value TEXT := COALESCE(NULLIF(p_payload ->> 'payment_type', ''), 'credit');
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'يجب تسجيل الدخول أولاً'; END IF;
  IF org IS NULL THEN SELECT organization_id INTO org FROM public.user_profiles WHERE id = uid; END IF;

  SELECT * INTO inv
  FROM public.invoices
  WHERE id = p_invoice_id
    AND deleted_at IS NULL
    AND COALESCE(status, 'completed') <> 'returned'
    AND COALESCE(payment_status, '') <> 'cancelled'
    AND ((org IS NOT NULL AND organization_id = org) OR (organization_id IS NULL AND user_id = uid))
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'الفاتورة غير موجودة أو غير قابلة للتعديل'; END IF;

  IF payment_type_value NOT IN ('credit', 'آجل', 'دين', 'cash', 'نقدي') THEN
    RAISE EXCEPTION 'نوع الدفع غير صحيح';
  END IF;
  new_total := COALESCE(NULLIF(p_payload ->> 'total_amount', '')::NUMERIC, inv.total_amount, 0);
  IF new_total < 0 THEN RAISE EXCEPTION 'إجمالي الفاتورة لا يمكن أن يكون سالباً'; END IF;

  old_total := GREATEST(COALESCE(inv.total_amount, 0), 0);
  old_remaining := GREATEST(COALESCE(inv.remaining_debt, 0), 0);
  paid_before := LEAST(old_total, GREATEST(old_total - old_remaining, 0));
  new_remaining := CASE
    WHEN payment_type_value IN ('credit', 'آجل', 'دين') THEN GREATEST(new_total - paid_before, 0)
    ELSE 0
  END;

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
    SELECT COALESCE(SUM(GREATEST(COALESCE(i.remaining_debt, 0), 0)), 0)
    INTO customer_balance
    FROM public.invoices i
    WHERE i.customer_id = inv.customer_id
      AND i.deleted_at IS NULL
      AND COALESCE(i.status, 'completed') <> 'returned';
    UPDATE public.customers SET balance = customer_balance, last_invoice_date = NOW() WHERE id = inv.customer_id;
  ELSE
    customer_balance := 0;
  END IF;

  RETURN jsonb_build_object(
    'invoice_id', inv.id,
    'total_amount', new_total,
    'remaining_debt', new_remaining,
    'payment_type', payment_type_value,
    'customer_balance', customer_balance
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.cancel_debt_invoice_atomic(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.edit_debt_invoice_atomic(UUID, JSONB) TO authenticated;
CREATE OR REPLACE FUNCTION public.delete_customer_debt_permanently(
  p_customer_id UUID,
  p_invoice_ids UUID[]
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  uid UUID := auth.uid();
  org UUID := NULLIF(auth.jwt() ->> 'organization_id', '')::UUID;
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
    AND (p_customer_id IS NULL OR i.customer_id = p_customer_id);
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
$$;

GRANT EXECUTE ON FUNCTION public.delete_customer_debt_permanently(UUID, UUID[]) TO authenticated;
NOTIFY pgrst, 'reload schema';
