-- Multi-currency: one base currency per store (every stored amount is in it) plus an optional
-- second currency the POS can take payment in. exchange_rate = units of the weaker currency
-- per 1 unit of the stronger one (e.g. 1500 for IQD/USD), so it reads the same either way round.

ALTER TABLE public.organization_settings
  ADD COLUMN IF NOT EXISTS secondary_currency text CHECK (secondary_currency ~ '^[A-Z]{3}$'),
  ADD COLUMN IF NOT EXISTS exchange_rate numeric CHECK (exchange_rate > 0);

ALTER TABLE public.invoices
  ADD COLUMN IF NOT EXISTS payment_currency text,
  ADD COLUMN IF NOT EXISTS exchange_rate numeric;

-- Record which currency the customer paid in (the wrapper passes extra payload keys through).
DO $$
DECLARE d text := pg_get_functiondef('public.create_sale_atomic__impl'::regproc);
BEGIN
  IF position('payment_currency' in d) = 0 THEN
    d := replace(d, 'RETURNING * INTO created_invoice;', $r$RETURNING * INTO created_invoice;
  IF coalesce(p_payload ->> 'payment_currency', '') ~ '^[A-Z]{3}$' AND coalesce(p_payload ->> 'exchange_rate', '') ~ '^[0-9]+(\.[0-9]+)?$' AND (p_payload ->> 'exchange_rate')::numeric > 0 THEN
    UPDATE public.invoices SET payment_currency = p_payload ->> 'payment_currency', exchange_rate = (p_payload ->> 'exchange_rate')::numeric
    WHERE id = created_invoice.id RETURNING * INTO created_invoice;
  END IF;$r$);
    EXECUTE d;
  END IF;
END $$;

-- Owner-only: re-express every amount of the store in a new base currency.
-- p_factor multiplies old amounts into the new currency; p_rate (weak-per-strong) becomes the
-- rate of the old base, which turns into the second currency.
CREATE OR REPLACE FUNCTION public.convert_store_currency(p_currency text, p_factor numeric, p_rate numeric)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  org uuid := public.get_my_org_id();
  old_base text;
  owner uuid;
  d int := CASE WHEN p_currency = 'IQD' THEN 0 ELSE 2 END;
BEGIN
  SELECT o.owner_id INTO owner FROM organizations o WHERE o.id = org;
  IF org IS NULL OR owner IS DISTINCT FROM auth.uid() THEN RAISE EXCEPTION 'فقط مالك المتجر يقدر يغير العملة الأساسية'; END IF;
  IF p_currency !~ '^[A-Z]{3}$' OR coalesce(p_factor, 0) <= 0 OR coalesce(p_rate, 0) <= 0 THEN RAISE EXCEPTION 'عملة أو سعر صرف غير صالح'; END IF;
  SELECT coalesce(s.default_currency, 'IQD') INTO old_base FROM organization_settings s WHERE s.user_id = owner;
  IF old_base = p_currency THEN RAISE EXCEPTION 'هذه هي العملة الحالية'; END IF;

  -- vouchers / products triggers rewrite these balances; snapshot them and set them last.
  CREATE TEMP TABLE _cv_t ON COMMIT DROP AS SELECT id, balance FROM treasuries WHERE organization_id = org;
  CREATE TEMP TABLE _cv_s ON COMMIT DROP AS SELECT id, balance FROM suppliers WHERE organization_id = org;
  CREATE TEMP TABLE _cv_w ON COMMIT DROP AS SELECT product_id, warehouse_id, avg_cost FROM product_warehouse_stock WHERE organization_id = org;

  UPDATE vouchers SET amount = round(amount * p_factor, d) WHERE organization_id = org;
  UPDATE products SET buy_price = round(buy_price * p_factor, d), sell_price = round(sell_price * p_factor, d), cost_price = round(cost_price * p_factor, d), wholesale_price = round(wholesale_price * p_factor, d) WHERE organization_id = org;
  UPDATE invoices SET total_amount = round(total_amount * p_factor, d), remaining_debt = round(remaining_debt * p_factor, d), discount = round(discount * p_factor, d), delivery_fee = round(delivery_fee * p_factor, d), paid_amount = round(paid_amount * p_factor, d), subtotal_amount = round(subtotal_amount * p_factor, d), discount_amount = round(discount_amount * p_factor, d), shipping_amount = round(shipping_amount * p_factor, d), return_previous_debt = round(return_previous_debt * p_factor, d), refunded_amount = round(refunded_amount * p_factor, d), currency = p_currency WHERE organization_id = org;
  UPDATE invoice_items SET price = round(price * p_factor, d), cost_price = round(cost_price * p_factor, d) WHERE organization_id = org;
  UPDATE customers SET balance = round(balance * p_factor, d) WHERE organization_id = org;
  UPDATE accounts SET balance = round(balance * p_factor, d) WHERE organization_id = org;
  UPDATE cash_closings SET expected_balance = round(expected_balance * p_factor, d), actual_balance = round(actual_balance * p_factor, d), difference = round(difference * p_factor, d) WHERE organization_id = org;
  UPDATE expenses SET amount = round(amount * p_factor, d) WHERE organization_id = org;
  UPDATE installments SET total_amount = round(total_amount * p_factor, d) WHERE organization_id = org;
  UPDATE installment_items SET amount = round(amount * p_factor, d) WHERE organization_id = org;
  UPDATE journal_entries SET total_amount = round(total_amount * p_factor, d) WHERE organization_id = org;
  UPDATE journal_entry_lines SET debit = round(debit * p_factor, d), credit = round(credit * p_factor, d) WHERE organization_id = org;
  UPDATE ledger SET amount = round(amount * p_factor, d) WHERE organization_id = org;
  UPDATE purchases SET total_cost = round(total_cost * p_factor, d), unit_cost = round(unit_cost * p_factor, d) WHERE organization_id = org;
  UPDATE sales_invoices SET total_amount = round(total_amount * p_factor, d) WHERE organization_id = org;

  UPDATE treasuries t SET balance = round(x.balance * p_factor, d), currency = p_currency FROM _cv_t x WHERE t.id = x.id;
  UPDATE suppliers t SET balance = round(x.balance * p_factor, d) FROM _cv_s x WHERE t.id = x.id;
  UPDATE product_warehouse_stock t SET avg_cost = round(x.avg_cost * p_factor, d) FROM _cv_w x WHERE t.product_id = x.product_id AND t.warehouse_id = x.warehouse_id;

  UPDATE organizations SET currency = p_currency WHERE id = org;
  UPDATE organization_settings SET default_currency = p_currency, secondary_currency = old_base, exchange_rate = p_rate WHERE user_id = owner;
END $$;

REVOKE ALL ON FUNCTION public.convert_store_currency(text, numeric, numeric) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.convert_store_currency(text, numeric, numeric) TO authenticated;

-- Today's rate: any staff member at the POS can update it (rates change daily); applies store-wide.
CREATE OR REPLACE FUNCTION public.set_exchange_rate(p_rate numeric)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE org uuid := public.get_my_org_id();
BEGIN
  IF org IS NULL THEN RAISE EXCEPTION 'لا يوجد متجر مرتبط بالحساب'; END IF;
  IF coalesce(p_rate, 0) <= 0 THEN RAISE EXCEPTION 'سعر صرف غير صالح'; END IF;
  UPDATE organization_settings s SET exchange_rate = p_rate FROM organizations o
  WHERE o.id = org AND s.user_id = o.owner_id AND s.secondary_currency IS NOT NULL;
END $$;

REVOKE ALL ON FUNCTION public.set_exchange_rate(numeric) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.set_exchange_rate(numeric) TO authenticated;
