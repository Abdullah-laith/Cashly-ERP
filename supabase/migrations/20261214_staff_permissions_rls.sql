-- Cashly: enforce staff permissions in the database (security audit item #5). Safe to re-run.
-- Run AFTER 20261212_org_rbac_unified.sql and 20261213_rls_hardening.sql.
--
-- Before: permissions were only hidden in the UI. Any active member could write any table of the
-- store and call any SECURITY DEFINER RPC (e.g. a cashier deleting invoices) straight from the browser.
-- After:
--  1) INSERT/UPDATE on each tenant table needs the permission that owns that screen.
--  2) Every SECURITY DEFINER RPC the app calls checks the permission before running.
--  3) audit_logs becomes append-only (no UPDATE from the browser).
-- Owners, admins, super admins and legacy owners (no profile) pass every check, as before.
-- Not covered here: SELECT stays org-wide (POS needs products, cost columns live in the same row).

-- The sales page shows edit / return / delete to owner, admin and manager roles (lib/permissions.ts canDeleteSales).
CREATE OR REPLACE FUNCTION public.is_manager_or_above()
RETURNS BOOLEAN LANGUAGE SQL STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(
    (SELECT is_super_admin OR (is_active AND role IN ('owner', 'admin', 'manager')) FROM public.user_profiles WHERE id = auth.uid()),
    EXISTS (SELECT 1 FROM public.organizations WHERE owner_id = auth.uid())
  )
$$;
GRANT EXECUTE ON FUNCTION public.is_manager_or_above() TO authenticated;

-- --------------------------------------------- 1) table write permissions
DO $$
DECLARE r RECORD; tenant TEXT :=
  '(organization_id = public.get_my_org_id() OR (organization_id IS NULL AND user_id = auth.uid()))';
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('products',                $p$public.has_staff_permission('manage_inventory') OR public.has_staff_permission('manage_purchases')$p$),
    ('product_warehouse_stock', $p$public.has_staff_permission('manage_inventory') OR public.has_staff_permission('manage_purchases')$p$),
    ('warehouses',              $p$public.has_staff_permission('manage_inventory')$p$),
    ('categories',              $p$public.has_staff_permission('manage_inventory')$p$),
    ('brands',                  $p$public.has_staff_permission('manage_inventory')$p$),
    ('unit_templates',          $p$public.has_staff_permission('manage_inventory')$p$),
    ('stock_transfers',         $p$public.has_staff_permission('manage_inventory')$p$),
    ('purchases',               $p$public.has_staff_permission('manage_purchases')$p$),
    ('suppliers',               $p$public.has_staff_permission('manage_purchases') OR public.has_staff_permission('manage_inventory')$p$),
    ('customers',               $p$public.has_staff_permission('manage_customers') OR public.has_staff_permission('pos_sell')$p$),
    ('invoices',                $p$public.has_staff_permission('pos_sell') OR public.has_staff_permission('manage_returns') OR public.has_staff_permission('manage_finance') OR public.is_manager_or_above()$p$),
    ('invoice_items',           $p$public.has_staff_permission('pos_sell') OR public.has_staff_permission('manage_returns') OR public.has_staff_permission('manage_finance') OR public.is_manager_or_above()$p$),
    ('sales_invoices',          $p$public.has_staff_permission('pos_sell') OR public.has_staff_permission('manage_returns') OR public.has_staff_permission('manage_finance') OR public.is_manager_or_above()$p$),
    ('expenses',                $p$public.has_staff_permission('manage_finance')$p$),
    ('vouchers',                $p$public.has_staff_permission('manage_finance')$p$),
    ('treasuries',              $p$public.has_staff_permission('manage_finance')$p$),
    ('accounts',                $p$public.has_staff_permission('manage_finance')$p$),
    ('cash_closings',           $p$public.has_staff_permission('manage_finance')$p$),
    ('installments',            $p$public.has_staff_permission('manage_finance')$p$),
    ('installment_items',       $p$public.has_staff_permission('manage_finance')$p$),
    ('chart_of_accounts',       $p$public.has_staff_permission('manage_finance')$p$),
    ('journal_entries',         $p$public.has_staff_permission('manage_finance')$p$),
    ('journal_entry_lines',     $p$public.has_staff_permission('manage_finance')$p$),
    ('ledger',                  $p$public.has_staff_permission('manage_finance')$p$),
    ('audit_logs',              'TRUE')  -- any member may append; UPDATE is removed below
  ) AS v(t, perm) LOOP
    CONTINUE WHEN to_regclass('public.' || r.t) IS NULL;
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', r.t || '_org_insert', r.t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', r.t || '_org_update', r.t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK (public.is_my_account_active() AND %s AND (%s))',
                   r.t || '_org_insert', r.t, tenant, r.perm);
    CONTINUE WHEN r.t = 'audit_logs';
    EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING (public.is_my_account_active() AND %s AND (%s)) WITH CHECK (%s)',
                   r.t || '_org_update', r.t, tenant, r.perm, tenant);
  END LOOP;
END $$;

-- --------------------------------------------- 2) permission gate in front of SECURITY DEFINER RPCs
-- Each function is renamed to <name>__impl (no EXECUTE for app users) and a same-signature wrapper
-- checks the permission, then calls it. Function bodies are untouched.
-- NOTE: a later `CREATE OR REPLACE FUNCTION <name>` replaces the wrapper; re-run this file afterwards.
-- $do$ (not $$): the generated function text below must not contain the block's own delimiter.
DO $do$
DECLARE r RECORD; p RECORD; impl TEXT; sig TEXT; res TEXT; calls TEXT; body TEXT;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('create_sale_atomic',                 $c$public.has_staff_permission('pos_sell')$c$),
    ('edit_invoice_atomic',                $c$public.is_manager_or_above() OR public.has_staff_permission('delete_records')$c$),
    ('soft_delete_invoice_atomic',         $c$public.is_manager_or_above() OR public.has_staff_permission('delete_records')$c$),
    ('restore_invoice_atomic',             $c$public.is_manager_or_above() OR public.has_staff_permission('delete_records')$c$),
    ('return_invoice_atomic',              $c$public.is_manager_or_above() OR public.has_staff_permission('manage_returns')$c$),
    ('undo_return_invoice_atomic',         $c$public.has_staff_permission('manage_returns')$c$),
    ('delete_invoice_with_items',          $c$public.has_staff_permission('delete_records')$c$),
    ('cancel_debt_invoice_atomic',         $c$public.has_staff_permission('manage_finance')$c$),
    ('edit_debt_invoice_atomic',           $c$public.has_staff_permission('manage_finance')$c$),
    ('delete_customer_debt_permanently',   $c$public.has_staff_permission('manage_finance') AND public.has_staff_permission('delete_records')$c$),
    ('record_debt_payment_by_invoice_ids', $c$public.has_staff_permission('manage_finance')$c$),
    ('record_customer_debt_payment',       $c$public.has_staff_permission('manage_finance')$c$),
    ('record_legacy_debt_payment',         $c$public.has_staff_permission('manage_finance')$c$)
  ) AS v(fname, cond) LOOP
    impl := r.fname || '__impl';
    FOR p IN SELECT oid, prosrc, pronargs FROM pg_proc
             WHERE pronamespace = 'public'::regnamespace AND proname = r.fname AND prosecdef LOOP
      CONTINUE WHEN p.prosrc LIKE '%' || impl || '%';  -- already wrapped
      sig := pg_get_function_identity_arguments(p.oid);
      res := pg_get_function_result(p.oid);
      EXECUTE format('DROP FUNCTION IF EXISTS public.%I(%s)', impl, sig);  -- stale impl from an older run
      EXECUTE format('ALTER FUNCTION public.%I(%s) RENAME TO %I', r.fname, sig, impl);
      EXECUTE format('REVOKE ALL ON FUNCTION public.%I(%s) FROM PUBLIC, anon, authenticated', impl, sig);
      SELECT COALESCE(string_agg('$' || i, ', ' ORDER BY i), '') INTO calls FROM generate_series(1, p.pronargs) i;
      body := CASE WHEN res = 'void' THEN format('PERFORM public.%I(%s);', impl, calls)
                   WHEN res LIKE 'SETOF %' OR res LIKE 'TABLE(%' THEN format('RETURN QUERY SELECT * FROM public.%I(%s);', impl, calls)
                   ELSE format('RETURN public.%I(%s);', impl, calls) END;
      EXECUTE format($f$CREATE FUNCTION public.%I(%s) RETURNS %s LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $w$
BEGIN
  IF NOT (%s) THEN RAISE EXCEPTION 'ليس لديك صلاحية لهذه العملية' USING ERRCODE = '42501'; END IF;
  %s
END $w$ $f$, r.fname, pg_get_function_arguments(p.oid), res, r.cond, body);
      EXECUTE format('REVOKE ALL ON FUNCTION public.%I(%s) FROM PUBLIC, anon', r.fname, sig);
      EXECUTE format('GRANT EXECUTE ON FUNCTION public.%I(%s) TO authenticated', r.fname, sig);
    END LOOP;
  END LOOP;
END $do$;

NOTIFY pgrst, 'reload schema';

-- Self-check (SQL editor):
--   SELECT proname, prosrc LIKE '%__impl%' AS wrapped FROM pg_proc
--   WHERE pronamespace = 'public'::regnamespace AND proname LIKE '%_atomic' ORDER BY 1;   -- wrappers show TRUE
--   As a cashier: SELECT soft_delete_invoice_atomic(...)  -> ERROR 42501
--                 UPDATE products SET sell_price = 1 ...  -> 0 rows (RLS)
