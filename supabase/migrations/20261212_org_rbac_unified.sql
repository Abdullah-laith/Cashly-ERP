-- Cashly: unified organization tenancy + staff RBAC RLS.
-- Safe to re-run. Run it LAST (after staff_rbac.sql / multi_tenant_isolation.sql),
-- because those older files replace policies with user_id-only versions.
--
-- What it fixes:
--  1) Backfills organization_id on legacy rows (the old backfill used auth.uid(),
--     which is NULL in the SQL Editor, so it never ran) -> staff now see the
--     owner's products, warehouses, customers, treasuries...
--  2) BEFORE INSERT trigger fills organization_id/user_id when the client omits them.
--  3) One policy set per table: any ACTIVE member of the same organization can
--     read/write; DELETE needs delete_records; nothing crosses organizations.

-- ---------------------------------------------------------------- helpers
CREATE OR REPLACE FUNCTION public.get_my_org_id()
RETURNS UUID LANGUAGE SQL STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(
    (SELECT organization_id FROM public.user_profiles WHERE id = auth.uid()),
    (SELECT id FROM public.organizations WHERE owner_id = auth.uid() LIMIT 1)
  )
$$;

-- No profile row = legacy owner account, treated as active.
CREATE OR REPLACE FUNCTION public.is_my_account_active()
RETURNS BOOLEAN LANGUAGE SQL STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE((SELECT is_active FROM public.user_profiles WHERE id = auth.uid()), TRUE)
$$;

CREATE OR REPLACE FUNCTION public.has_staff_permission(permission_name TEXT)
RETURNS BOOLEAN LANGUAGE SQL STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(
    (SELECT is_super_admin OR role IN ('owner','admin')
            OR (is_active AND COALESCE(permissions, '{}'::jsonb) ->> permission_name = 'true')
     FROM public.user_profiles WHERE id = auth.uid()),
    EXISTS (SELECT 1 FROM public.organizations WHERE owner_id = auth.uid())
  )
$$;

CREATE OR REPLACE FUNCTION public.set_row_tenant()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.organization_id IS NULL THEN NEW.organization_id := public.get_my_org_id(); END IF;
  IF NEW.user_id IS NULL THEN NEW.user_id := auth.uid(); END IF;
  RETURN NEW;
END $$;

GRANT EXECUTE ON FUNCTION public.get_my_org_id() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_my_account_active() TO authenticated;
GRANT EXECUTE ON FUNCTION public.has_staff_permission(TEXT) TO authenticated;

-- ---------------------------------------------- link owners to their org
UPDATE public.user_profiles p SET organization_id = o.id
FROM public.organizations o
WHERE o.owner_id = p.id AND p.organization_id IS NULL;

UPDATE public.organization_settings s SET organization_id = o.id
FROM public.organizations o
WHERE o.owner_id = s.user_id AND s.organization_id IS NULL;

-- Legacy per-user invoice numbers can collide inside one organization
-- (unique index invoices_organization_invoice_number_idx). Keep the store's
-- existing invoice as-is and suffix the colliding legacy one, e.g. INV-123-a1b2.
DO $$
DECLARE renamed INT;
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'invoices' AND column_name = 'invoice_number') THEN
    WITH m AS (
      SELECT id AS uid, organization_id AS org_id FROM public.user_profiles WHERE organization_id IS NOT NULL
      UNION ALL
      SELECT o.owner_id, o.id FROM public.organizations o
      WHERE o.owner_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM public.user_profiles p WHERE p.id = o.owner_id AND p.organization_id IS NOT NULL)
    ), target AS (
      SELECT i.id, i.organization_id IS NULL AS legacy,
             row_number() OVER (PARTITION BY COALESCE(i.organization_id, m.org_id), i.invoice_number
                                ORDER BY (i.organization_id IS NULL), i.id::text) AS rn
      FROM public.invoices i LEFT JOIN m ON i.organization_id IS NULL AND i.user_id = m.uid
      WHERE i.invoice_number IS NOT NULL AND COALESCE(i.organization_id, m.org_id) IS NOT NULL
    )
    UPDATE public.invoices i SET invoice_number = i.invoice_number || '-' || left(i.id::text, 4)
    FROM target t WHERE t.id = i.id AND t.legacy AND t.rn > 1;
    GET DIAGNOSTICS renamed = ROW_COUNT;
    RAISE NOTICE 'renamed % colliding legacy invoice numbers', renamed;
  END IF;
END $$;

-- ------------------------------------------ tenant tables: backfill + RLS
DO $$
DECLARE t TEXT; pol TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'products','product_warehouse_stock','warehouses','categories','brands','unit_templates',
    'stock_transfers','invoices','sales_invoices','invoice_items','customers','suppliers',
    'purchases','expenses','vouchers','treasuries','accounts','cash_closings','installments',
    'installment_items','chart_of_accounts','journal_entries','journal_entry_lines','ledger','audit_logs'
  ] LOOP
    CONTINUE WHEN to_regclass('public.' || t) IS NULL;

    EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS organization_id UUID', t);
    EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS user_id UUID', t);
    EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON public.%I (organization_id)', t || '_organization_id_idx', t);

    -- backfill: user_id -> that user's organization (staff profile or owned org)
    EXECUTE format($q$
      UPDATE public.%I t SET organization_id = m.org_id
      FROM (
        SELECT id AS uid, organization_id AS org_id FROM public.user_profiles WHERE organization_id IS NOT NULL
        UNION ALL
        SELECT o.owner_id, o.id FROM public.organizations o
        WHERE o.owner_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM public.user_profiles p WHERE p.id = o.owner_id AND p.organization_id IS NOT NULL)
      ) m
      WHERE t.organization_id IS NULL AND t.user_id = m.uid $q$, t);

    -- auto-fill tenant on insert
    EXECUTE format('DROP TRIGGER IF EXISTS set_row_tenant ON public.%I', t);
    EXECUTE format('CREATE TRIGGER set_row_tenant BEFORE INSERT ON public.%I FOR EACH ROW EXECUTE FUNCTION public.set_row_tenant()', t);

    -- replace every existing policy on the table (old user_id-only / USING(true) ones)
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    FOR pol IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = t LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', pol, t);
    END LOOP;
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (public.is_my_account_active() AND (organization_id = public.get_my_org_id() OR (organization_id IS NULL AND user_id = auth.uid())))', t || '_org_select', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK (public.is_my_account_active() AND (organization_id = public.get_my_org_id() OR (organization_id IS NULL AND user_id = auth.uid())))', t || '_org_insert', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING (public.is_my_account_active() AND (organization_id = public.get_my_org_id() OR (organization_id IS NULL AND user_id = auth.uid()))) WITH CHECK (organization_id = public.get_my_org_id() OR (organization_id IS NULL AND user_id = auth.uid()))', t || '_org_update', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING (public.is_my_account_active() AND public.has_staff_permission(''delete_records'') AND (organization_id = public.get_my_org_id() OR (organization_id IS NULL AND user_id = auth.uid())))', t || '_org_delete', t);
  END LOOP;
END $$;

-- child rows: inherit tenant from parent where user_id was never set
DO $$ BEGIN
  IF to_regclass('public.invoice_items') IS NOT NULL THEN
    UPDATE public.invoice_items ii SET organization_id = i.organization_id
    FROM public.invoices i WHERE ii.invoice_id = i.id AND ii.organization_id IS NULL AND i.organization_id IS NOT NULL;
  END IF;
  IF to_regclass('public.product_warehouse_stock') IS NOT NULL THEN
    UPDATE public.product_warehouse_stock s SET organization_id = p.organization_id
    FROM public.products p WHERE s.product_id = p.id AND s.organization_id IS NULL AND p.organization_id IS NOT NULL;
  END IF;
END $$;

-- ------------------------------------------------------- organizations
ALTER TABLE public.organizations ENABLE ROW LEVEL SECURITY;
DO $$ DECLARE pol TEXT; BEGIN
  FOR pol IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'organizations' LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.organizations', pol);
  END LOOP;
END $$;
CREATE POLICY organizations_member_select ON public.organizations FOR SELECT TO authenticated
  USING (id = public.get_my_org_id() OR owner_id = auth.uid());
CREATE POLICY organizations_owner_insert ON public.organizations FOR INSERT TO authenticated
  WITH CHECK (owner_id = auth.uid());
CREATE POLICY organizations_settings_update ON public.organizations FOR UPDATE TO authenticated
  USING (id = public.get_my_org_id() AND public.has_staff_permission('manage_settings'))
  WITH CHECK (id = public.get_my_org_id());

-- --------------------------------------------------------- user_profiles
ALTER TABLE public.user_profiles ENABLE ROW LEVEL SECURITY;
DO $$ DECLARE pol TEXT; BEGIN
  FOR pol IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'user_profiles' LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.user_profiles', pol);
  END LOOP;
END $$;
CREATE POLICY user_profiles_select ON public.user_profiles FOR SELECT TO authenticated
  USING (id = auth.uid() OR (organization_id IS NOT NULL AND organization_id = public.get_my_org_id()));
CREATE POLICY user_profiles_insert_self ON public.user_profiles FOR INSERT TO authenticated
  WITH CHECK (id = auth.uid());
-- self-edit cannot change role/permissions/org: those go through /api/staff (service role)
CREATE POLICY user_profiles_update ON public.user_profiles FOR UPDATE TO authenticated
  USING (id = auth.uid() OR (organization_id = public.get_my_org_id() AND public.has_staff_permission('manage_users')))
  WITH CHECK (organization_id IS NOT DISTINCT FROM public.get_my_org_id() OR id = auth.uid());

-- Staff must not raise their own role/permissions. Changes by the service role
-- (auth.uid() IS NULL, i.e. /api/staff/*) are always allowed.
CREATE OR REPLACE FUNCTION public.guard_user_profile_update()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL THEN RETURN NEW; END IF;
  IF NEW.is_super_admin IS DISTINCT FROM OLD.is_super_admin THEN
    RAISE EXCEPTION 'not allowed to change is_super_admin';
  END IF;
  IF (NEW.role IS DISTINCT FROM OLD.role OR NEW.permissions IS DISTINCT FROM OLD.permissions
      OR NEW.organization_id IS DISTINCT FROM OLD.organization_id OR NEW.is_active IS DISTINCT FROM OLD.is_active)
     AND (NEW.id = auth.uid() OR NOT public.has_staff_permission('manage_users')) THEN
    RAISE EXCEPTION 'not allowed to change role or permissions';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS guard_user_profile_update ON public.user_profiles;
CREATE TRIGGER guard_user_profile_update BEFORE UPDATE ON public.user_profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_user_profile_update();

-- -------------------------------------------- organization_settings (logo)
ALTER TABLE public.organization_settings ENABLE ROW LEVEL SECURITY;
DO $$ DECLARE pol TEXT; BEGIN
  FOR pol IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'organization_settings' LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.organization_settings', pol);
  END LOOP;
END $$;
CREATE POLICY org_settings_select ON public.organization_settings FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR organization_id = public.get_my_org_id()
         OR user_id IN (SELECT owner_id FROM public.organizations WHERE id = public.get_my_org_id()));
CREATE POLICY org_settings_insert ON public.organization_settings FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid());
CREATE POLICY org_settings_update ON public.organization_settings FOR UPDATE TO authenticated
  USING (user_id = auth.uid() OR (organization_id = public.get_my_org_id() AND public.has_staff_permission('manage_settings')))
  WITH CHECK (user_id = auth.uid() OR organization_id = public.get_my_org_id());

NOTIFY pgrst, 'reload schema';

-- Quick check after running (should return 0 for each table you use):
-- SELECT 'products', count(*) FROM products WHERE organization_id IS NULL
-- UNION ALL SELECT 'warehouses', count(*) FROM warehouses WHERE organization_id IS NULL
-- UNION ALL SELECT 'customers', count(*) FROM customers WHERE organization_id IS NULL;
