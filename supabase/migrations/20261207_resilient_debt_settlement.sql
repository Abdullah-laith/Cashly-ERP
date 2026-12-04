-- Resilient debt settlement: repair stale customer balances and settle legacy invoices atomically.
-- This file is safe to paste into Supabase SQL Editor and can be applied repeatedly.

ALTER TABLE IF EXISTS public.user_profiles
  ADD COLUMN IF NOT EXISTS organization_id UUID;

ALTER TABLE IF EXISTS public.customers
  ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS organization_id UUID,
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

ALTER TABLE IF EXISTS public.invoices
  ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS organization_id UUID,
  ADD COLUMN IF NOT EXISTS status TEXT,
  ADD COLUMN IF NOT EXISTS customer_name TEXT,
  ADD COLUMN IF NOT EXISTS customer_phone TEXT,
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

-- Populate tenant ownership where the row owner is known.
UPDATE public.customers c
SET organization_id = p.organization_id
FROM public.user_profiles p
WHERE c.organization_id IS NULL AND c.user_id = p.id AND p.organization_id IS NOT NULL;

-- Do not backfill invoices.organization_id here. Existing per-user invoice
-- numbers can collide within an organization, and invoice ownership is not
-- needed for settlement: the RPC accepts owner-scoped legacy invoices.

UPDATE public.vouchers v
SET organization_id = p.organization_id
FROM public.user_profiles p
WHERE v.organization_id IS NULL AND v.user_id = p.id AND p.organization_id IS NOT NULL;

-- One-time repair: the invoice ledger is the source of truth for receivables.
UPDATE public.customers c
SET balance = COALESCE((
  SELECT SUM(GREATEST(COALESCE(i.remaining_debt, 0), 0))
  FROM public.invoices i
  WHERE i.customer_id = c.id
    AND i.deleted_at IS NULL
    AND COALESCE(i.status, 'completed') <> 'returned'
), 0);

-- Link only unambiguous legacy identities. Ambiguous names are left visible for review.
WITH candidate_links AS (
  SELECT i.id AS invoice_id, (array_agg(c.id))[1] AS customer_id
  FROM public.invoices i
  JOIN public.customers c ON c.deleted_at IS NULL
    AND (
      (
        NULLIF(regexp_replace(translate(COALESCE(i.customer_phone, ''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), '\s+', '', 'g'), '') IS NOT NULL
        AND regexp_replace(translate(COALESCE(c.phone, ''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), '\s+', '', 'g') = regexp_replace(translate(COALESCE(i.customer_phone, ''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), '\s+', '', 'g')
      )
      OR (
        NULLIF(regexp_replace(translate(COALESCE(i.customer_phone, ''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), '\s+', '', 'g'), '') IS NULL
        AND lower(regexp_replace(translate(COALESCE(c.name, ''), 'أإآةى', 'اااهي'), '\s+', '', 'g')) = lower(regexp_replace(translate(COALESCE(i.customer_name, ''), 'أإآةى', 'اااهي'), '\s+', '', 'g'))
      )
    )
    AND (
      (i.organization_id IS NOT NULL AND c.organization_id = i.organization_id)
      OR (i.organization_id IS NULL AND c.organization_id IS NULL AND i.user_id = c.user_id)
    )
  WHERE i.customer_id IS NULL
    AND i.deleted_at IS NULL
    AND COALESCE(i.status, 'completed') <> 'returned'
  GROUP BY i.id
  HAVING COUNT(*) = 1
)
UPDATE public.invoices i
SET customer_id = candidate_links.customer_id
FROM candidate_links
WHERE i.id = candidate_links.invoice_id AND i.customer_id IS NULL;

UPDATE public.customers c
SET balance = COALESCE((
  SELECT SUM(GREATEST(COALESCE(i.remaining_debt, 0), 0))
  FROM public.invoices i
  WHERE i.customer_id = c.id
    AND i.deleted_at IS NULL
    AND COALESCE(i.status, 'completed') <> 'returned'
), 0);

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
  effective_org_id UUID := NULLIF(auth.jwt() ->> 'organization_id', '')::UUID;
  customer_row public.customers;
  treasury_row public.treasuries;
  invoice_row RECORD;
  voucher_id UUID;
  remaining NUMERIC := p_amount;
  applied NUMERIC := 0;
  total_before NUMERIC := 0;
  total_after NUMERIC := 0;
  updated_invoice_count INTEGER := 0;
  changed_rows INTEGER := 0;
BEGIN
  IF owner_id IS NULL THEN RAISE EXCEPTION 'يجب تسجيل الدخول أولاً'; END IF;
  IF effective_org_id IS NULL THEN
    SELECT up.organization_id INTO effective_org_id FROM public.user_profiles up WHERE up.id = owner_id;
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'مبلغ الدفعة يجب أن يكون أكبر من صفر'; END IF;

  SELECT c.* INTO customer_row
  FROM public.customers c
  WHERE c.id = p_customer_id
    AND c.deleted_at IS NULL
    AND ((effective_org_id IS NOT NULL AND c.organization_id = effective_org_id) OR (c.organization_id IS NULL AND c.user_id = owner_id))
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'العميل غير تابع لحسابك'; END IF;

  SELECT COALESCE(SUM(GREATEST(COALESCE(i.remaining_debt, 0), 0)), 0) INTO total_before
  FROM public.invoices i
  WHERE i.customer_id = p_customer_id
    AND i.deleted_at IS NULL
    AND COALESCE(i.status, 'completed') <> 'returned'
    AND ((effective_org_id IS NOT NULL AND i.organization_id = effective_org_id) OR (i.organization_id IS NULL AND i.user_id = owner_id));
  IF p_amount > total_before + 0.0001 THEN RAISE EXCEPTION 'مبلغ الدفعة أكبر من رصيد العميل'; END IF;

  SELECT t.* INTO treasury_row
  FROM public.treasuries t
  WHERE ((effective_org_id IS NOT NULL AND t.organization_id = effective_org_id) OR (t.organization_id IS NULL AND t.user_id = owner_id))
  ORDER BY t.is_default DESC NULLS LAST, t.created_at ASC, t.id ASC
  LIMIT 1
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'أنشئ صندوقاً قبل تسجيل التحصيل'; END IF;

  FOR invoice_row IN
    SELECT i.id, i.total_amount, GREATEST(COALESCE(i.remaining_debt, 0), 0) AS remaining_debt
    FROM public.invoices i
    WHERE i.customer_id = p_customer_id
      AND i.deleted_at IS NULL
      AND COALESCE(i.status, 'completed') <> 'returned'
      AND GREATEST(COALESCE(i.remaining_debt, 0), 0) > 0
      AND ((effective_org_id IS NOT NULL AND i.organization_id = effective_org_id) OR (i.organization_id IS NULL AND i.user_id = owner_id))
    ORDER BY i.created_at ASC, i.id ASC
    FOR UPDATE
  LOOP
    EXIT WHEN remaining <= 0.0001;
    applied := LEAST(remaining, invoice_row.remaining_debt);
    UPDATE public.invoices i
    SET remaining_debt = GREATEST(COALESCE(i.remaining_debt, 0) - applied, 0),
        paid_amount = GREATEST(COALESCE(i.total_amount, 0) - GREATEST(COALESCE(i.remaining_debt, 0) - applied, 0), 0),
        payment_status = CASE WHEN GREATEST(COALESCE(i.remaining_debt, 0) - applied, 0) <= 0 THEN 'paid' ELSE 'partial' END
    WHERE i.id = invoice_row.id;
    GET DIAGNOSTICS changed_rows = ROW_COUNT;
    IF changed_rows <> 1 THEN RAISE EXCEPTION 'فشل تحديث الفاتورة %', invoice_row.id; END IF;
    updated_invoice_count := updated_invoice_count + 1;
    remaining := remaining - applied;
  END LOOP;
  IF remaining > 0.0001 OR updated_invoice_count = 0 THEN RAISE EXCEPTION 'لم يتم تحديث أي فاتورة للدين'; END IF;

  INSERT INTO public.vouchers (type, amount, treasury_id, account_id, description, payment_method, transaction_date, user_id, organization_id)
  VALUES ('receipt', p_amount, treasury_row.id, p_customer_id, COALESCE(p_description, 'تحصيل دفعة من العميل'), p_payment_method, CURRENT_DATE, owner_id, COALESCE(customer_row.organization_id, effective_org_id))
  RETURNING id INTO voucher_id;

  SELECT COALESCE(SUM(GREATEST(COALESCE(i.remaining_debt, 0), 0)), 0) INTO total_after
  FROM public.invoices i
  WHERE i.customer_id = p_customer_id
    AND i.deleted_at IS NULL
    AND COALESCE(i.status, 'completed') <> 'returned'
    AND ((effective_org_id IS NOT NULL AND i.organization_id = effective_org_id) OR (i.organization_id IS NULL AND i.user_id = owner_id));
  UPDATE public.customers SET balance = total_after, last_invoice_date = NOW() WHERE id = p_customer_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'فشل تحديث رصيد العميل'; END IF;
  UPDATE public.treasuries SET balance = COALESCE(balance, 0) + p_amount WHERE id = treasury_row.id;
  IF NOT FOUND THEN RAISE EXCEPTION 'فشل تحديث الصندوق'; END IF;

  RETURN jsonb_build_object('voucher_id', voucher_id, 'customer_id', p_customer_id, 'amount', p_amount,
    'updated_invoice_count', updated_invoice_count, 'remaining_before', total_before, 'remaining_after', total_after,
    'payment_status', CASE WHEN total_after <= 0 THEN 'paid' ELSE 'partial' END);
END;
$$;

CREATE OR REPLACE FUNCTION public.record_legacy_debt_payment(
  p_customer_name TEXT, p_customer_phone TEXT, p_amount NUMERIC,
  p_payment_method TEXT DEFAULT 'نقداً', p_description TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  owner_id UUID := auth.uid();
  effective_org_id UUID := NULLIF(auth.jwt() ->> 'organization_id', '')::UUID;
  customer_row public.customers;
  normalized_name TEXT := lower(regexp_replace(translate(COALESCE(p_customer_name, ''), 'أإآةى', 'اااهي'), '\s+', '', 'g'));
  normalized_phone TEXT := regexp_replace(translate(COALESCE(p_customer_phone, ''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), '\s+', '', 'g');
  matched_count INTEGER := 0;
BEGIN
  IF owner_id IS NULL THEN RAISE EXCEPTION 'يجب تسجيل الدخول أولاً'; END IF;
  IF effective_org_id IS NULL THEN
    SELECT up.organization_id INTO effective_org_id FROM public.user_profiles up WHERE up.id = owner_id;
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'مبلغ الدفعة يجب أن يكون أكبر من صفر'; END IF;

  SELECT COUNT(*) INTO matched_count
  FROM public.customers c
  WHERE c.deleted_at IS NULL
    AND ((effective_org_id IS NOT NULL AND c.organization_id = effective_org_id) OR (c.organization_id IS NULL AND c.user_id = owner_id))
    AND ((normalized_phone <> '' AND regexp_replace(translate(COALESCE(c.phone, ''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), '\s+', '', 'g') = normalized_phone)
      OR (normalized_phone = '' AND lower(regexp_replace(translate(COALESCE(c.name, ''), 'أإآةى', 'اااهي'), '\s+', '', 'g')) = normalized_name));
  IF matched_count > 1 THEN RAISE EXCEPTION 'يوجد أكثر من عميل مطابق للدين القديم'; END IF;

  IF matched_count = 1 THEN
    SELECT c.* INTO customer_row
    FROM public.customers c
    WHERE c.deleted_at IS NULL
      AND ((effective_org_id IS NOT NULL AND c.organization_id = effective_org_id) OR (c.organization_id IS NULL AND c.user_id = owner_id))
      AND ((normalized_phone <> '' AND regexp_replace(translate(COALESCE(c.phone, ''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), '\s+', '', 'g') = normalized_phone)
        OR (normalized_phone = '' AND lower(regexp_replace(translate(COALESCE(c.name, ''), 'أإآةى', 'اااهي'), '\s+', '', 'g')) = normalized_name))
    ORDER BY c.created_at ASC, c.id ASC LIMIT 1 FOR UPDATE;
  ELSE
    INSERT INTO public.customers (name, phone, user_id, organization_id, balance, last_invoice_date)
    VALUES (COALESCE(NULLIF(trim(p_customer_name), ''), 'زبون غير محدد'), NULLIF(trim(p_customer_phone), ''), owner_id, effective_org_id, 0, NOW())
    RETURNING * INTO customer_row;
  END IF;

  UPDATE public.invoices i
  SET customer_id = customer_row.id, organization_id = COALESCE(i.organization_id, effective_org_id), user_id = COALESCE(i.user_id, owner_id)
  WHERE i.customer_id IS NULL
    AND i.deleted_at IS NULL
    AND COALESCE(i.status, 'completed') <> 'returned'
    AND ((effective_org_id IS NOT NULL AND i.organization_id = effective_org_id) OR (i.organization_id IS NULL AND i.user_id = owner_id))
    AND ((normalized_phone <> '' AND regexp_replace(translate(COALESCE(i.customer_phone, ''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), '\s+', '', 'g') = normalized_phone)
      OR (normalized_phone = '' AND lower(regexp_replace(translate(COALESCE(i.customer_name, ''), 'أإآةى', 'اااهي'), '\s+', '', 'g')) = normalized_name));

  RETURN public.record_customer_debt_payment(customer_row.id, p_amount, p_payment_method, p_description);
END;
$$;

GRANT EXECUTE ON FUNCTION public.record_customer_debt_payment(UUID, NUMERIC, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_legacy_debt_payment(TEXT, TEXT, NUMERIC, TEXT, TEXT) TO authenticated;
NOTIFY pgrst, 'reload schema';
