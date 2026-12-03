-- Unified settlement for legacy credit invoices without customer_id.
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
  owner_id UUID := auth.uid();
  org_id UUID := NULLIF(auth.jwt() ->> 'organization_id', '')::UUID;
  customer_row public.customers;
  invoice_row RECORD;
  remaining NUMERIC := p_amount;
  applied NUMERIC := 0;
  treasury_row public.treasuries;
  voucher_id UUID;
  normalized_name TEXT := lower(regexp_replace(translate(COALESCE(p_customer_name, ''), 'أإآةى', 'اااهي'), '\s+', '', 'g'));
  normalized_phone TEXT := regexp_replace(translate(COALESCE(p_customer_phone, ''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), '\s+', '', 'g');
BEGIN
  IF owner_id IS NULL THEN RAISE EXCEPTION 'يجب تسجيل الدخول أولاً'; END IF;
  IF org_id IS NULL THEN SELECT organization_id INTO org_id FROM public.user_profiles WHERE id = owner_id; END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'مبلغ الدفعة يجب أن يكون أكبر من صفر'; END IF;

  SELECT * INTO customer_row FROM public.customers c
  WHERE c.deleted_at IS NULL
    AND ((org_id IS NOT NULL AND c.organization_id = org_id) OR (c.organization_id IS NULL AND c.user_id = owner_id))
    AND ((normalized_phone <> '' AND regexp_replace(translate(COALESCE(c.phone, ''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), '\s+', '', 'g') = normalized_phone)
      OR (normalized_phone = '' AND lower(regexp_replace(translate(COALESCE(c.name, ''), 'أإآةى', 'اااهي'), '\s+', '', 'g')) = normalized_name))
  ORDER BY c.created_at ASC LIMIT 1 FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.customers (name, phone, user_id, organization_id, balance, last_invoice_date)
    VALUES (COALESCE(NULLIF(trim(p_customer_name), ''), 'زبون غير محدد'), NULLIF(trim(p_customer_phone), ''), owner_id, org_id, 0, NOW())
    RETURNING * INTO customer_row;
  END IF;

  UPDATE public.invoices i SET customer_id = customer_row.id
  WHERE i.customer_id IS NULL AND i.deleted_at IS NULL AND COALESCE(i.status, 'completed') <> 'returned'
    AND ((org_id IS NOT NULL AND i.organization_id = org_id) OR (i.organization_id IS NULL AND i.user_id = owner_id))
    AND ((normalized_phone <> '' AND regexp_replace(translate(COALESCE(i.customer_phone, ''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), '\s+', '', 'g') = normalized_phone)
      OR (normalized_phone = '' AND lower(regexp_replace(translate(COALESCE(i.customer_name, ''), 'أإآةى', 'اااهي'), '\s+', '', 'g')) = normalized_name));

  SELECT * INTO treasury_row FROM public.treasuries t
  WHERE ((org_id IS NOT NULL AND t.organization_id = org_id) OR (t.organization_id IS NULL AND t.user_id = owner_id))
  ORDER BY t.is_default DESC NULLS LAST, t.created_at ASC LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'أنشئ صندوقاً قبل تسجيل التحصيل'; END IF;

  FOR invoice_row IN SELECT id, remaining_debt FROM public.invoices WHERE customer_id = customer_row.id AND deleted_at IS NULL AND COALESCE(status, 'completed') <> 'returned' AND COALESCE(remaining_debt, 0) > 0 ORDER BY created_at ASC, id ASC FOR UPDATE LOOP
    EXIT WHEN remaining <= 0;
    applied := LEAST(remaining, COALESCE(invoice_row.remaining_debt, 0));
    UPDATE public.invoices SET remaining_debt = remaining_debt - applied WHERE id = invoice_row.id;
    remaining := remaining - applied;
  END LOOP;
  IF remaining > 0.0001 THEN RAISE EXCEPTION 'مبلغ الدفعة أكبر من إجمالي دين العميل'; END IF;

  INSERT INTO public.vouchers (type, amount, treasury_id, account_id, description, payment_method, transaction_date, user_id, organization_id)
  VALUES ('receipt', p_amount, treasury_row.id, customer_row.id, COALESCE(p_description, 'تحصيل دفعة من العميل'), p_payment_method, CURRENT_DATE, owner_id, COALESCE(customer_row.organization_id, org_id)) RETURNING id INTO voucher_id;
  UPDATE public.customers SET balance = COALESCE((SELECT SUM(remaining_debt) FROM public.invoices WHERE customer_id = customer_row.id AND deleted_at IS NULL AND COALESCE(status, 'completed') <> 'returned'), 0), last_invoice_date = NOW() WHERE id = customer_row.id;
  UPDATE public.treasuries SET balance = COALESCE(balance, 0) + p_amount WHERE id = treasury_row.id;
  RETURN jsonb_build_object('voucher_id', voucher_id, 'customer_id', customer_row.id, 'amount', p_amount, 'treasury_id', treasury_row.id);
END;
$$;
GRANT EXECUTE ON FUNCTION public.record_legacy_debt_payment(TEXT, TEXT, NUMERIC, TEXT, TEXT) TO authenticated;
