-- Cashly: critical fixes from QA_AUDIT_REPORT.md. Safe to re-run. Run in the Supabase SQL Editor AFTER 20261220.
--  1) customers.governorate / customer_channel   (C-1, C-2: customer form + POS customer list returned 400)
--  2) invoices.payment_method                     (C-9: POS saved Ki Card / Zain Cash nowhere)
--  3) cash_closings table + tenant RLS            (C-5: "تأكيد وتقفيل الصندوق" returned 404)
--  4) RPCs read the org from get_my_org_id()      (C-4: return / delete / edit / restore failed for every new store,
--     instead of auth.jwt() ->> 'organization_id'       the JWT carries no organization_id claim)
--  5) default cash box + warehouse per store      (C-3: new stores could not collect debts)
--  6) purchases keep a weighted-average cost      (C-8: cost was overwritten with the last unit price)

-- --------------------------------------------- 1) customer profile columns
ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS governorate TEXT,
  ADD COLUMN IF NOT EXISTS customer_channel TEXT;

-- --------------------------------------------- 2) payment method on invoices
ALTER TABLE public.invoices ADD COLUMN IF NOT EXISTS payment_method TEXT;

-- --------------------------------------------- 3) cash closings (20261201 never created it; tenant rules as in 20261212/14/18)
CREATE TABLE IF NOT EXISTS public.cash_closings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID,
  user_id UUID,
  employee_name TEXT NOT NULL,
  expected_balance NUMERIC(19,4) NOT NULL DEFAULT 0,
  actual_balance NUMERIC(19,4) NOT NULL DEFAULT 0,
  difference NUMERIC(19,4) NOT NULL DEFAULT 0,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS cash_closings_organization_id_idx ON public.cash_closings (organization_id);

DROP TRIGGER IF EXISTS set_row_tenant ON public.cash_closings;
CREATE TRIGGER set_row_tenant BEFORE INSERT ON public.cash_closings FOR EACH ROW EXECUTE FUNCTION public.set_row_tenant();

ALTER TABLE public.cash_closings ENABLE ROW LEVEL SECURITY;
DO $$
DECLARE pol TEXT;
  tenant TEXT := '(organization_id = public.get_my_org_id() OR (organization_id IS NULL AND user_id = auth.uid()))';
  fin TEXT := $p$public.has_staff_permission('manage_finance')$p$;
BEGIN
  FOR pol IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'cash_closings' LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.cash_closings', pol);
  END LOOP;
  EXECUTE format('CREATE POLICY cash_closings_org_select ON public.cash_closings FOR SELECT TO authenticated USING (public.is_my_account_active() AND %s)', tenant);
  EXECUTE format('CREATE POLICY cash_closings_org_insert ON public.cash_closings FOR INSERT TO authenticated WITH CHECK (public.is_my_account_active() AND %s AND (%s))', tenant, fin);
  EXECUTE format('CREATE POLICY cash_closings_org_update ON public.cash_closings FOR UPDATE TO authenticated USING (public.is_my_account_active() AND %s AND (%s)) WITH CHECK (%s)', tenant, fin, tenant);
  EXECUTE format('CREATE POLICY cash_closings_org_delete ON public.cash_closings FOR DELETE TO authenticated USING (public.is_my_account_active() AND public.has_staff_permission(''delete_records'') AND %s)', tenant);
  EXECUTE format('CREATE POLICY cash_closings_fin_read ON public.cash_closings AS RESTRICTIVE FOR SELECT TO authenticated USING (%s OR public.has_staff_permission(''view_reports''))', fin);
END $$;

-- --------------------------------------------- 4) org from get_my_org_id() in every RPC that still reads the JWT claim
-- Rewrites the function text in place (same technique as 20261218), so it also covers the __impl bodies behind
-- the 20261214 permission wrappers. CREATE OR REPLACE keeps owners and grants.
DO $do$
DECLARE r RECORD; def TEXT;
BEGIN
  FOR r IN SELECT p.oid, p.proname FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace AND p.prokind = 'f'
             AND p.prosrc ~* 'auth\.jwt\(\)\s*->>\s*''organization_id''' LOOP
    def := regexp_replace(pg_get_functiondef(r.oid),
             'NULLIF\(\s*auth\.jwt\(\)\s*->>\s*''organization_id''\s*,\s*''''\s*\)\s*::\s*uuid',
             'public.get_my_org_id()', 'gi');
    IF def ~* 'auth\.jwt\(\)\s*->>\s*''organization_id''' THEN
      RAISE NOTICE 'Cashly: % still reads the JWT organization_id in an unknown form; fix it by hand', r.proname;
    ELSE
      EXECUTE def;
    END IF;
  END LOOP;
END $do$;

-- --------------------------------------------- 5) every store starts with a cash box and a warehouse
CREATE OR REPLACE FUNCTION public.provision_org_defaults()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.treasuries t WHERE t.organization_id = NEW.id OR (t.organization_id IS NULL AND t.user_id = NEW.owner_id)) THEN
    INSERT INTO public.treasuries (name, organization_id, user_id, is_default) VALUES ('الصندوق الرئيسي', NEW.id, NEW.owner_id, TRUE);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.warehouses w WHERE w.organization_id = NEW.id OR (w.organization_id IS NULL AND w.user_id = NEW.owner_id)) THEN
    INSERT INTO public.warehouses (name, organization_id, user_id, is_default) VALUES ('المخزن الرئيسي', NEW.id, NEW.owner_id, TRUE);
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.provision_org_defaults() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS provision_org_defaults ON public.organizations;
CREATE TRIGGER provision_org_defaults AFTER INSERT ON public.organizations FOR EACH ROW EXECUTE FUNCTION public.provision_org_defaults();

-- backfill stores that have neither (only adds rows; existing cash boxes / warehouses are untouched)
INSERT INTO public.treasuries (name, organization_id, user_id, is_default)
SELECT 'الصندوق الرئيسي', o.id, o.owner_id, TRUE FROM public.organizations o
WHERE NOT EXISTS (SELECT 1 FROM public.treasuries t WHERE t.organization_id = o.id OR (t.organization_id IS NULL AND t.user_id = o.owner_id));
INSERT INTO public.warehouses (name, organization_id, user_id, is_default)
SELECT 'المخزن الرئيسي', o.id, o.owner_id, TRUE FROM public.organizations o
WHERE NOT EXISTS (SELECT 1 FROM public.warehouses w WHERE w.organization_id = o.id OR (w.organization_id IS NULL AND w.user_id = o.owner_id));

-- --------------------------------------------- 6) purchase: weighted-average cost instead of last unit price
-- At this point in the function product_warehouse_stock already includes the new quantity, so the stock held
-- before the purchase is SUM(quantity) - quantity_param. The old cost is read through the 20261219 helper because
-- products.cost_price has no direct SELECT for API roles (the function is SECURITY INVOKER).
-- e.g. 3 @ 50,000 + 5 @ 60,000 -> 56,250 (was 60,000).
DO $do$
DECLARE r RECORD; def TEXT;
  old_txt CONSTANT TEXT := 'SET cost_price = unit_cost_param';
  new_txt CONSTANT TEXT := $t$SET cost_price = (SELECT CASE WHEN o.q > 0 AND o.c IS NOT NULL THEN (o.q * o.c + quantity_param * unit_cost_param) / (o.q + quantity_param) ELSE unit_cost_param END FROM (SELECT GREATEST(COALESCE((SELECT SUM(s.quantity) FROM public.product_warehouse_stock s WHERE s.product_id = product_id_param), 0) - quantity_param, 0) AS q, public.product_cost_price(product_id_param) AS c) o)$t$;
BEGIN
  FOR r IN SELECT oid FROM pg_proc
           WHERE pronamespace = 'public'::regnamespace AND proname IN ('create_purchase_with_stock', 'create_purchase_with_stock__impl')
             AND prosrc LIKE '%' || old_txt || '%' LOOP
    def := replace(pg_get_functiondef(r.oid), old_txt, new_txt);
    EXECUTE def;
  END LOOP;
END $do$;

NOTIFY pgrst, 'reload schema';

-- Self-check (SQL editor):
--   SELECT proname FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosrc ILIKE '%auth.jwt() ->> ''organization_id''%';  -> 0 rows
--   SELECT o.name FROM organizations o WHERE NOT EXISTS (SELECT 1 FROM treasuries t WHERE t.organization_id = o.id);                -> 0 rows
--   SELECT governorate FROM customers LIMIT 1;  SELECT payment_method FROM invoices LIMIT 1;  SELECT * FROM cash_closings LIMIT 1;   -> no error
