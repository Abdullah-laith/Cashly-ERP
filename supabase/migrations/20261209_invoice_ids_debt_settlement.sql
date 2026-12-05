-- Unified debt settlement by invoice ids.
-- One RPC for every debt row (linked customer or legacy name/phone).
-- No customers.balance check: invoices.remaining_debt is the only source of truth.
-- Safe to run repeatedly in Supabase SQL Editor.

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

CREATE OR REPLACE FUNCTION public.record_debt_payment_by_invoice_ids(
  p_invoice_ids UUID[],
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
  v_uid UUID := auth.uid();
  v_org UUID := NULLIF(auth.jwt() ->> 'organization_id', '')::UUID;
  v_ids UUID[];
  v_found INTEGER := 0;
  v_before NUMERIC := 0;
  v_after NUMERIC := 0;
  v_left NUMERIC := p_amount;
  v_applied NUMERIC;
  v_new NUMERIC;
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
  END LOOP;
  IF v_updated = 0 OR v_left > 0.0001 THEN RAISE EXCEPTION 'لم يتم تحديث أي فاتورة للدين'; END IF;

  v_customer_ids := ARRAY(SELECT DISTINCT i.customer_id FROM public.invoices i WHERE i.id = ANY(v_ids) AND i.customer_id IS NOT NULL);
  SELECT COALESCE(v_org, (SELECT i.organization_id FROM public.invoices i WHERE i.id = ANY(v_ids) AND i.organization_id IS NOT NULL LIMIT 1)) INTO v_voucher_org;

  INSERT INTO public.vouchers (type, amount, treasury_id, account_id, description, payment_method, transaction_date, user_id, organization_id)
  VALUES ('receipt', p_amount, v_treasury.id,
          CASE WHEN cardinality(v_customer_ids) = 1 THEN v_customer_ids[1] ELSE NULL END,
          COALESCE(NULLIF(trim(p_description), ''), 'تحصيل دفعة من العميل'),
          p_payment_method, CURRENT_DATE, v_uid, v_voucher_org)
  RETURNING id INTO v_voucher_id;

  UPDATE public.treasuries SET balance = COALESCE(balance, 0) + p_amount WHERE id = v_treasury.id;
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
$$;

-- Old RPCs become thin wrappers so no copy with the customers.balance check survives.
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
  v_uid UUID := auth.uid();
  v_org UUID := NULLIF(auth.jwt() ->> 'organization_id', '')::UUID;
  v_ids UUID[];
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'يجب تسجيل الدخول أولاً'; END IF;
  IF v_org IS NULL THEN SELECT up.organization_id INTO v_org FROM public.user_profiles up WHERE up.id = v_uid; END IF;
  v_ids := ARRAY(
    SELECT i.id FROM public.invoices i
    WHERE i.customer_id = p_customer_id
      AND i.deleted_at IS NULL
      AND COALESCE(i.status, 'completed') <> 'returned'
      AND COALESCE(i.payment_status, '') <> 'cancelled'
      AND GREATEST(COALESCE(i.remaining_debt, CASE WHEN i.payment_type IN ('credit', 'آجل', 'دين') THEN i.total_amount ELSE 0 END), 0) > 0
      AND ((v_org IS NOT NULL AND i.organization_id = v_org) OR i.user_id = v_uid)
  );
  IF cardinality(v_ids) = 0 THEN RAISE EXCEPTION 'لا توجد فواتير مفتوحة لهذا العميل'; END IF;
  RETURN public.record_debt_payment_by_invoice_ids(v_ids, p_amount, p_payment_method, p_description);
END;
$$;

CREATE OR REPLACE FUNCTION public.record_legacy_debt_payment(
  p_customer_name TEXT,
  p_customer_phone TEXT,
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
  v_uid UUID := auth.uid();
  v_org UUID := NULLIF(auth.jwt() ->> 'organization_id', '')::UUID;
  v_name TEXT := lower(regexp_replace(translate(COALESCE(p_customer_name, ''), 'أإآةى', 'اااهي'), '\s+', '', 'g'));
  v_phone TEXT := regexp_replace(translate(COALESCE(p_customer_phone, ''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), '\s+', '', 'g');
  v_ids UUID[];
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'يجب تسجيل الدخول أولاً'; END IF;
  IF v_org IS NULL THEN SELECT up.organization_id INTO v_org FROM public.user_profiles up WHERE up.id = v_uid; END IF;
  v_ids := ARRAY(
    SELECT i.id FROM public.invoices i
    WHERE i.customer_id IS NULL
      AND i.deleted_at IS NULL
      AND COALESCE(i.status, 'completed') <> 'returned'
      AND COALESCE(i.payment_status, '') <> 'cancelled'
      AND GREATEST(COALESCE(i.remaining_debt, CASE WHEN i.payment_type IN ('credit', 'آجل', 'دين') THEN i.total_amount ELSE 0 END), 0) > 0
      AND ((v_org IS NOT NULL AND i.organization_id = v_org) OR i.user_id = v_uid)
      AND ((v_phone <> '' AND regexp_replace(translate(COALESCE(i.customer_phone, ''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), '\s+', '', 'g') = v_phone)
        OR (v_phone = '' AND lower(regexp_replace(translate(COALESCE(i.customer_name, ''), 'أإآةى', 'اااهي'), '\s+', '', 'g')) = v_name))
  );
  IF cardinality(v_ids) = 0 THEN RAISE EXCEPTION 'لا توجد فواتير مفتوحة لهذا العميل'; END IF;
  RETURN public.record_debt_payment_by_invoice_ids(v_ids, p_amount, p_payment_method, p_description);
END;
$$;

GRANT EXECUTE ON FUNCTION public.record_debt_payment_by_invoice_ids(UUID[], NUMERIC, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_customer_debt_payment(UUID, NUMERIC, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_legacy_debt_payment(TEXT, TEXT, NUMERIC, TEXT, TEXT) TO authenticated;

NOTIFY pgrst, 'reload schema';
