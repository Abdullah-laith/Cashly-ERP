-- Security fixes (money): stored balances and money columns change only through the
-- SECURITY DEFINER money paths, never by a direct PostgREST write.
-- Table-level grants make column REVOKE ineffective, so this uses a guard trigger.
-- The guard is SECURITY INVOKER: current_user is 'authenticated'/'anon' for direct API writes,
-- and the function owner (postgres) inside definer RPCs/triggers, which stay allowed.

CREATE OR REPLACE FUNCTION public.guard_money_columns()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $function$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN RETURN NEW; END IF;

  IF TG_TABLE_NAME IN ('suppliers', 'customers') THEN
    IF TG_OP = 'INSERT' AND COALESCE(NEW.balance, 0) <> 0
       OR TG_OP = 'UPDATE' AND NEW.balance IS DISTINCT FROM OLD.balance THEN
      RAISE EXCEPTION 'balance can only change through invoices, purchases or vouchers' USING ERRCODE = '42501';
    END IF;

  ELSIF TG_TABLE_NAME = 'purchases' THEN
    IF TG_OP = 'INSERT' THEN
      NEW.money_applied := FALSE;  -- only create_purchase_with_stock moves money
    ELSIF NEW.money_applied IS DISTINCT FROM OLD.money_applied
       OR (OLD.money_applied AND (NEW.total_cost, NEW.payment_type, NEW.treasury_id, NEW.supplier_id)
           IS DISTINCT FROM (OLD.total_cost, OLD.payment_type, OLD.treasury_id, OLD.supplier_id)) THEN
      RAISE EXCEPTION 'money fields of a posted purchase cannot be edited directly' USING ERRCODE = '42501';
    END IF;

  ELSIF TG_TABLE_NAME = 'invoices' AND TG_OP = 'UPDATE' THEN
    -- Cashiers may only fix the payment method; corrections go through the manager-gated RPCs.
    IF NOT (public.is_manager_or_above() OR public.has_staff_permission('delete_records'))
       AND (to_jsonb(NEW) - 'payment_method' - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'payment_method' - 'updated_at') THEN
      RAISE EXCEPTION 'invoice changes require a manager' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END $function$;

CREATE TRIGGER zz_guard_money BEFORE INSERT OR UPDATE ON public.suppliers FOR EACH ROW EXECUTE FUNCTION public.guard_money_columns();
CREATE TRIGGER zz_guard_money BEFORE INSERT OR UPDATE ON public.customers FOR EACH ROW EXECUTE FUNCTION public.guard_money_columns();
CREATE TRIGGER zz_guard_money BEFORE INSERT OR UPDATE ON public.purchases FOR EACH ROW EXECUTE FUNCTION public.guard_money_columns();
CREATE TRIGGER zz_guard_money BEFORE UPDATE ON public.invoices FOR EACH ROW EXECUTE FUNCTION public.guard_money_columns();

-- Deleting a voucher/expense reverses cash, so it needs finance permission as well as delete_records.
DROP POLICY IF EXISTS vouchers_org_delete ON public.vouchers;
CREATE POLICY vouchers_org_delete ON public.vouchers FOR DELETE TO authenticated USING (
  is_my_account_active() AND has_staff_permission('delete_records') AND has_staff_permission('manage_finance')
  AND ((organization_id = get_my_org_id()) OR (organization_id IS NULL AND user_id = (SELECT auth.uid()))));
DROP POLICY IF EXISTS expenses_org_delete ON public.expenses;
CREATE POLICY expenses_org_delete ON public.expenses FOR DELETE TO authenticated USING (
  is_my_account_active() AND has_staff_permission('delete_records') AND has_staff_permission('manage_finance')
  AND ((organization_id = get_my_org_id()) OR (organization_id IS NULL AND user_id = (SELECT auth.uid()))));
