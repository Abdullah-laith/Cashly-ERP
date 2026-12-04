-- Atomic debt settlement contract: never report success without invoice rows changed.
-- Apply this migration in Supabase before using the updated debt center.

ALTER TABLE IF EXISTS public.invoices
  ADD COLUMN IF NOT EXISTS paid_amount NUMERIC(19,4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS payment_status TEXT;

ALTER TABLE IF EXISTS public.vouchers
  ADD COLUMN IF NOT EXISTS payment_method TEXT,
  ADD COLUMN IF NOT EXISTS transaction_date DATE DEFAULT CURRENT_DATE,
  ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS organization_id UUID;

ALTER TABLE IF EXISTS public.treasuries
  ADD COLUMN IF NOT EXISTS is_default BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS organization_id UUID;

UPDATE public.invoices
SET paid_amount = GREATEST(COALESCE(total_amount, 0) - COALESCE(remaining_debt, 0), 0),
    payment_status = CASE WHEN COALESCE(remaining_debt, 0) <= 0 THEN 'paid' ELSE 'partial' END
WHERE paid_amount = 0 OR payment_status IS NULL;

CREATE OR REPLACE FUNCTION public.record_customer_debt_payment(
  p_customer_id UUID,
  p_amount NUMERIC,
  p_payment_method TEXT DEFAULT 'نقداً',
  p_description TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  owner_id UUID := auth.uid();
  jwt_org_id UUID := NULLIF(auth.jwt() ->> 'organization_id', '')::UUID;
  effective_org_id UUID;
  customer_row public.customers;
  invoice_row RECORD;
  remaining NUMERIC := p_amount;
  applied NUMERIC := 0;
  total_before NUMERIC := 0;
  total_after NUMERIC := 0;
  updated_invoice_count INTEGER := 0;
  changed_rows INTEGER := 0;
  treasury_row public.treasuries;
  voucher_id UUID;
BEGIN
  IF owner_id IS NULL THEN RAISE EXCEPTION 'يجب تسجيل الدخول أولاً'; END IF;
  IF jwt_org_id IS NULL THEN SELECT organization_id INTO effective_org_id FROM public.user_profiles WHERE id = owner_id; ELSE effective_org_id := jwt_org_id; END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'مبلغ الدفعة يجب أن يكون أكبر من صفر'; END IF;

  SELECT * INTO customer_row FROM public.customers
  WHERE id = p_customer_id AND deleted_at IS NULL
    AND (user_id = owner_id OR (effective_org_id IS NOT NULL AND organization_id = effective_org_id))
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'العميل غير تابع لحسابك'; END IF;

  SELECT COALESCE(SUM(remaining_debt), 0) INTO total_before
  FROM public.invoices
  WHERE customer_id = p_customer_id AND deleted_at IS NULL
    AND COALESCE(status, 'completed') <> 'returned';
  IF p_amount > total_before + 0.0001 THEN RAISE EXCEPTION 'مبلغ الدفعة أكبر من رصيد العميل'; END IF;

  SELECT * INTO treasury_row FROM public.treasuries
  WHERE ((effective_org_id IS NOT NULL AND organization_id = effective_org_id) OR (organization_id IS NULL AND user_id = owner_id))
  ORDER BY is_default DESC NULLS LAST, created_at ASC LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'أنشئ صندوقاً قبل تسجيل التحصيل'; END IF;

  FOR invoice_row IN
    SELECT id, total_amount, remaining_debt FROM public.invoices
    WHERE customer_id = p_customer_id AND deleted_at IS NULL
      AND COALESCE(status, 'completed') <> 'returned' AND COALESCE(remaining_debt, 0) > 0
    ORDER BY created_at ASC, id ASC FOR UPDATE
  LOOP
    EXIT WHEN remaining <= 0;
    applied := LEAST(remaining, COALESCE(invoice_row.remaining_debt, 0));
    UPDATE public.invoices
    SET remaining_debt = GREATEST(COALESCE(remaining_debt, 0) - applied, 0),
        paid_amount = GREATEST(COALESCE(total_amount, 0) - GREATEST(COALESCE(remaining_debt, 0) - applied, 0), 0),
        payment_status = CASE WHEN GREATEST(COALESCE(remaining_debt, 0) - applied, 0) <= 0 THEN 'paid' ELSE 'partial' END
    WHERE id = invoice_row.id AND COALESCE(remaining_debt, 0) >= applied;
    GET DIAGNOSTICS changed_rows = ROW_COUNT;
    IF changed_rows <> 1 THEN RAISE EXCEPTION 'فشل تحديث الفاتورة %', invoice_row.id; END IF;
    updated_invoice_count := updated_invoice_count + changed_rows;
    remaining := remaining - applied;
  END LOOP;
  IF remaining > 0.0001 OR updated_invoice_count = 0 THEN RAISE EXCEPTION 'لم يتم تحديث أي فاتورة للدين'; END IF;

  INSERT INTO public.vouchers (type, amount, treasury_id, account_id, description, payment_method, transaction_date, user_id, organization_id)
  VALUES ('receipt', p_amount, treasury_row.id, p_customer_id, COALESCE(p_description, 'تحصيل دفعة من العميل'), p_payment_method, CURRENT_DATE, owner_id, COALESCE(customer_row.organization_id, effective_org_id))
  RETURNING id INTO voucher_id;

  SELECT COALESCE(SUM(remaining_debt), 0) INTO total_after
  FROM public.invoices
  WHERE customer_id = p_customer_id AND deleted_at IS NULL AND COALESCE(status, 'completed') <> 'returned';
  UPDATE public.customers SET balance = total_after, last_invoice_date = NOW() WHERE id = p_customer_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'فشل تحديث رصيد العميل'; END IF;
  UPDATE public.treasuries SET balance = COALESCE(balance, 0) + p_amount WHERE id = treasury_row.id;
  IF NOT FOUND THEN RAISE EXCEPTION 'فشل تحديث الصندوق'; END IF;

  RETURN jsonb_build_object('voucher_id', voucher_id, 'customer_id', p_customer_id,
    'amount', p_amount, 'updated_invoice_count', updated_invoice_count,
    'remaining_before', total_before, 'remaining_after', total_after,
    'payment_status', CASE WHEN total_after <= 0 THEN 'paid' ELSE 'partial' END);
END;
$$;
GRANT EXECUTE ON FUNCTION public.record_customer_debt_payment(UUID, NUMERIC, TEXT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.record_legacy_debt_payment(
  p_customer_name TEXT, p_customer_phone TEXT, p_amount NUMERIC,
  p_payment_method TEXT DEFAULT 'نقداً', p_description TEXT DEFAULT NULL
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  owner_id UUID := auth.uid(); org_id UUID := NULLIF(auth.jwt() ->> 'organization_id', '')::UUID;
  customer_row public.customers; normalized_name TEXT; normalized_phone TEXT;
BEGIN
  IF owner_id IS NULL THEN RAISE EXCEPTION 'يجب تسجيل الدخول أولاً'; END IF;
  IF org_id IS NULL THEN SELECT organization_id INTO org_id FROM public.user_profiles WHERE id = owner_id; END IF;
  normalized_name := lower(regexp_replace(translate(COALESCE(p_customer_name, ''), 'أإآةى', 'اااهي'), '\s+', '', 'g'));
  normalized_phone := regexp_replace(translate(COALESCE(p_customer_phone, ''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), '\s+', '', 'g');
  SELECT c.* INTO customer_row FROM public.customers c WHERE c.deleted_at IS NULL
    AND ((org_id IS NOT NULL AND c.organization_id = org_id) OR (c.organization_id IS NULL AND c.user_id = owner_id))
    AND ((normalized_phone <> '' AND regexp_replace(translate(COALESCE(c.phone, ''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), '\s+', '', 'g') = normalized_phone)
      OR (normalized_phone = '' AND lower(regexp_replace(translate(COALESCE(c.name, ''), 'أإآةى', 'اااهي'), '\s+', '', 'g')) = normalized_name))
    ORDER BY c.created_at ASC LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'تعذر العثور على العميل المرتبط بالدين القديم'; END IF;
  UPDATE public.invoices SET customer_id = customer_row.id
    WHERE customer_id IS NULL AND deleted_at IS NULL AND COALESCE(status, 'completed') <> 'returned'
      AND ((org_id IS NOT NULL AND organization_id = org_id) OR (organization_id IS NULL AND user_id = owner_id))
      AND ((normalized_phone <> '' AND regexp_replace(translate(COALESCE(customer_phone, ''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), '\s+', '', 'g') = normalized_phone)
        OR (normalized_phone = '' AND lower(regexp_replace(translate(COALESCE(customer_name, ''), 'أإآةى', 'اااهي'), '\s+', '', 'g')) = normalized_name));
  RETURN public.record_customer_debt_payment(customer_row.id, p_amount, p_payment_method, p_description);
END;
$$;
GRANT EXECUTE ON FUNCTION public.record_legacy_debt_payment(TEXT, TEXT, NUMERIC, TEXT, TEXT) TO authenticated;
NOTIFY pgrst, 'reload schema';
