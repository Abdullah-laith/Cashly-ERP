-- Cashly: atomic customer debt collection.
-- Creates a receipt voucher, allocates it to the oldest open invoices,
-- updates the customer balance, and increases the selected treasury together.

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
  customer_row public.customers;
  invoice_row RECORD;
  remaining NUMERIC := p_amount;
  applied NUMERIC := 0;
  treasury_row public.treasuries;
  voucher_id UUID;
BEGIN
  IF owner_id IS NULL THEN RAISE EXCEPTION 'يجب تسجيل الدخول أولاً'; END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'مبلغ الدفعة يجب أن يكون أكبر من صفر'; END IF;

  SELECT * INTO customer_row
  FROM public.customers
  WHERE id = p_customer_id AND deleted_at IS NULL
    AND (user_id = owner_id OR (jwt_org_id IS NOT NULL AND organization_id = jwt_org_id))
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'العميل غير تابع لحسابك'; END IF;
  IF p_amount > COALESCE((SELECT SUM(remaining_debt) FROM public.invoices WHERE customer_id = p_customer_id AND deleted_at IS NULL AND COALESCE(status, 'completed') <> 'returned'), 0) + 0.0001 THEN RAISE EXCEPTION 'مبلغ الدفعة أكبر من رصيد العميل'; END IF;

  SELECT * INTO treasury_row
  FROM public.treasuries
  WHERE ((organization_id = NULLIF(auth.jwt() ->> 'organization_id', '')::UUID) OR (organization_id IS NULL AND user_id = owner_id))
  ORDER BY is_default DESC NULLS LAST, created_at ASC
  LIMIT 1
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'أنشئ صندوقاً قبل تسجيل التحصيل'; END IF;

  INSERT INTO public.vouchers (type, amount, treasury_id, account_id, description, payment_method, transaction_date, user_id, organization_id)
  VALUES ('receipt', p_amount, treasury_row.id, p_customer_id, COALESCE(p_description, 'تحصيل دفعة من العميل'), p_payment_method, CURRENT_DATE, owner_id, COALESCE(customer_row.organization_id, jwt_org_id))
  RETURNING id INTO voucher_id;

  FOR invoice_row IN
    SELECT id, remaining_debt
    FROM public.invoices
    WHERE customer_id = p_customer_id AND deleted_at IS NULL
      AND COALESCE(status, 'completed') <> 'returned' AND COALESCE(remaining_debt, 0) > 0
    ORDER BY created_at ASC, id ASC
    FOR UPDATE
  LOOP
    EXIT WHEN remaining <= 0;
    applied := LEAST(remaining, COALESCE(invoice_row.remaining_debt, 0));
    UPDATE public.invoices SET remaining_debt = remaining_debt - applied WHERE id = invoice_row.id;
    remaining := remaining - applied;
  END LOOP;

  UPDATE public.customers SET balance = COALESCE((SELECT SUM(remaining_debt) FROM public.invoices WHERE customer_id = p_customer_id AND deleted_at IS NULL AND COALESCE(status, 'completed') <> 'returned'), 0), last_invoice_date = NOW() WHERE id = p_customer_id;
  UPDATE public.treasuries SET balance = COALESCE(balance, 0) + p_amount WHERE id = treasury_row.id;

  RETURN jsonb_build_object('voucher_id', voucher_id, 'customer_id', p_customer_id, 'amount', p_amount, 'treasury_id', treasury_row.id);
END;
$$;

GRANT EXECUTE ON FUNCTION public.record_customer_debt_payment(UUID, NUMERIC, TEXT, TEXT) TO authenticated;
