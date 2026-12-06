-- Cashly: C-6 from QA_AUDIT_REPORT.md. The cash box balance (treasuries.balance) now follows every cash voucher.
--  Before: only debt collection (record_debt_payment_by_invoice_ids) moved the balance. Expense vouchers never
--  reduced it and receipts written from the vouchers page never increased it.
--  Now: one trigger on vouchers applies receipt (+) / expense (-) for cash vouchers, on insert, edit and delete.
--  Card / bank-transfer / deferred vouchers do not touch the cash box, the same rule the closing page uses.
--  Sales are unchanged here: create_sale_atomic / return / delete already move the balance of the invoice's
--  treasury; the POS now only links a treasury when the payment method is cash (app/dashboard/invoicing).
--  Existing balances are NOT recalculated: opening balances were typed by hand and cannot be rebuilt from history.

-- +1 receipt, -1 expense, 0 when the money does not go through the cash box.
CREATE OR REPLACE FUNCTION public.voucher_cash_sign(p_type TEXT, p_method TEXT)
RETURNS INTEGER LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN COALESCE(NULLIF(trim(p_method), ''), 'نقداً') NOT IN ('نقداً', 'نقدي', 'نقدا', 'cash') THEN 0
    WHEN p_type = 'receipt' THEN 1
    WHEN p_type = 'expense' THEN -1
    ELSE 0 END
$$;

-- A cash voucher saved without a cash box goes to the store's default one (runs after set_row_tenant: triggers fire by name).
CREATE OR REPLACE FUNCTION public.vouchers_default_treasury()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.treasury_id IS NULL AND public.voucher_cash_sign(NEW.type, NEW.payment_method) <> 0 THEN
    SELECT t.id INTO NEW.treasury_id FROM public.treasuries t
    WHERE (NEW.organization_id IS NOT NULL AND t.organization_id = NEW.organization_id)
       OR (NEW.organization_id IS NULL AND t.organization_id IS NULL AND t.user_id = NEW.user_id)
    ORDER BY t.is_default DESC NULLS LAST, t.created_at ASC, t.id ASC LIMIT 1;
  END IF;
  RETURN NEW;
END $$;

-- SECURITY DEFINER so cashiers collecting a debt can move the balance; the tenant match stops a voucher from
-- moving another store's cash box.
CREATE OR REPLACE FUNCTION public.vouchers_apply_treasury()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') AND OLD.treasury_id IS NOT NULL THEN
    UPDATE public.treasuries t SET balance = COALESCE(t.balance, 0) - public.voucher_cash_sign(OLD.type, OLD.payment_method) * COALESCE(OLD.amount, 0)
    WHERE t.id = OLD.treasury_id AND public.voucher_cash_sign(OLD.type, OLD.payment_method) <> 0
      AND ((OLD.organization_id IS NOT NULL AND t.organization_id = OLD.organization_id) OR (OLD.organization_id IS NULL AND t.organization_id IS NULL AND t.user_id = OLD.user_id));
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.treasury_id IS NOT NULL THEN
    UPDATE public.treasuries t SET balance = COALESCE(t.balance, 0) + public.voucher_cash_sign(NEW.type, NEW.payment_method) * COALESCE(NEW.amount, 0)
    WHERE t.id = NEW.treasury_id AND public.voucher_cash_sign(NEW.type, NEW.payment_method) <> 0
      AND ((NEW.organization_id IS NOT NULL AND t.organization_id = NEW.organization_id) OR (NEW.organization_id IS NULL AND t.organization_id IS NULL AND t.user_id = NEW.user_id));
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.vouchers_default_treasury() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.vouchers_apply_treasury() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS vouchers_default_treasury ON public.vouchers;
CREATE TRIGGER vouchers_default_treasury BEFORE INSERT ON public.vouchers FOR EACH ROW EXECUTE FUNCTION public.vouchers_default_treasury();
DROP TRIGGER IF EXISTS vouchers_apply_treasury ON public.vouchers;
CREATE TRIGGER vouchers_apply_treasury AFTER INSERT OR UPDATE OF amount, type, payment_method, treasury_id OR DELETE ON public.vouchers
  FOR EACH ROW EXECUTE FUNCTION public.vouchers_apply_treasury();

-- Debt collection inserts a receipt voucher, so the trigger now moves the balance; drop the RPC's own update
-- (otherwise every collection would count twice).
DO $do$
DECLARE r RECORD;
  old_txt CONSTANT TEXT := 'UPDATE public.treasuries SET balance = COALESCE(balance, 0) + p_amount WHERE id = v_treasury.id;';
BEGIN
  FOR r IN SELECT oid FROM pg_proc WHERE pronamespace = 'public'::regnamespace
           AND proname IN ('record_debt_payment_by_invoice_ids', 'record_debt_payment_by_invoice_ids__impl')
           AND prosrc LIKE '%' || old_txt || '%' LOOP
    EXECUTE replace(pg_get_functiondef(r.oid), old_txt, '-- cash box balance: vouchers_apply_treasury trigger');
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname LIKE 'record_debt_payment_by_invoice_ids%'
             AND prosrc ILIKE '%UPDATE public.treasuries SET balance%') THEN
    RAISE EXCEPTION 'Cashly: record_debt_payment_by_invoice_ids still updates the balance itself; fix by hand';
  END IF;
END $do$;

NOTIFY pgrst, 'reload schema';
