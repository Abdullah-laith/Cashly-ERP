-- Cashly staff RBAC and organization tenancy.
-- Run after the existing schema/migrations in Supabase SQL Editor.
-- This migration is idempotent and keeps legacy user_id data compatible.

CREATE TABLE IF NOT EXISTS public.user_profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT,
  full_name TEXT,
  is_super_admin BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.user_profiles
  ADD COLUMN IF NOT EXISTS organization_id UUID,
  ADD COLUMN IF NOT EXISTS role TEXT DEFAULT 'owner',
  ADD COLUMN IF NOT EXISTS permissions JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS full_name TEXT,
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS invited_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS email TEXT,
  ADD COLUMN IF NOT EXISTS is_super_admin BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE public.organizations
  ADD COLUMN IF NOT EXISTS owner_id UUID REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE public.organization_settings
  ADD COLUMN IF NOT EXISTS organization_id UUID;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_profiles_role_check') THEN
    ALTER TABLE public.user_profiles ADD CONSTRAINT user_profiles_role_check CHECK (role IN ('owner','manager','cashier','inventory','accountant','custom','admin','staff'));
  END IF;
END $$;

-- Link existing owners to their store. Existing organizations are preferred,
-- then the legacy settings row is used to create a missing organization.
INSERT INTO public.organizations (owner_id, name, subscription_status, trial_ends_at, subscription_ends_at, plan_name, admin_notes)
SELECT s.user_id, COALESCE(NULLIF(s.business_name, ''), NULLIF(s.org_name, ''), 'Cashly'),
       COALESCE(s.subscription_status, 'trial'), s.trial_ends_at, s.subscription_ends_at, s.plan_name, s.admin_notes
FROM public.organization_settings s
WHERE s.user_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM public.organizations o WHERE o.owner_id = s.user_id);

UPDATE public.user_profiles p
SET organization_id = o.id, role = 'owner', is_active = TRUE
FROM public.organizations o
WHERE o.owner_id = p.id AND (p.organization_id IS NULL OR p.role IS NULL OR p.role IN ('admin','staff'));

UPDATE public.user_profiles p
SET organization_id = o.id, role = 'owner', is_active = TRUE
FROM public.organizations o
WHERE o.owner_id = p.id AND p.organization_id IS NULL;

UPDATE public.user_profiles p SET email = u.email
FROM auth.users u WHERE u.id = p.id AND p.email IS NULL;

CREATE OR REPLACE FUNCTION public.get_my_org_id()
RETURNS UUID LANGUAGE SQL STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(
    (SELECT organization_id FROM public.user_profiles WHERE id = auth.uid()),
    (SELECT id FROM public.organizations WHERE owner_id = auth.uid() LIMIT 1)
  )
$$;

CREATE OR REPLACE FUNCTION public.is_my_account_active()
RETURNS BOOLEAN LANGUAGE SQL STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE((SELECT is_active FROM public.user_profiles WHERE id = auth.uid()), FALSE)
$$;

CREATE OR REPLACE FUNCTION public.has_staff_permission(permission_name TEXT)
RETURNS BOOLEAN LANGUAGE SQL STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE((SELECT is_super_admin OR role IN ('owner','admin') OR (is_active AND COALESCE(permissions, '{}'::jsonb) ->> permission_name = 'true') FROM public.user_profiles WHERE id = auth.uid()), FALSE)
$$;

-- Add tenant columns where the application already has a business table.
DO $$
DECLARE loop_table TEXT; loop_policy TEXT;
BEGIN
  FOREACH loop_table IN ARRAY ARRAY[
    'products','product_warehouse_stock','warehouses','invoices','sales_invoices','invoice_items',
    'customers','suppliers','purchases','expenses','vouchers','audit_logs','treasuries','installments',
    'installment_items','chart_of_accounts','journal_entries','journal_entry_lines','ledger'
  ] LOOP
    IF to_regclass('public.' || loop_table) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS organization_id UUID', loop_table);
      EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL', loop_table);
      IF EXISTS (SELECT 1 FROM information_schema.columns c WHERE c.table_schema = 'public' AND c.table_name = loop_table AND c.column_name = 'user_id') THEN
        EXECUTE format('UPDATE public.%I t SET organization_id = public.get_my_org_id() WHERE t.organization_id IS NULL AND t.user_id = auth.uid()', loop_table);
      END IF;
      EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON public.%I (organization_id)', loop_table || '_organization_id_idx', loop_table);
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', loop_table);
      FOR loop_policy IN SELECT p.policyname FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = loop_table LOOP
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', loop_policy, loop_table);
      END LOOP;
      EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (public.is_my_account_active() AND (organization_id = public.get_my_org_id() OR (organization_id IS NULL AND user_id = auth.uid())))', loop_table || '_staff_select', loop_table);
      EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK (public.is_my_account_active() AND (organization_id = public.get_my_org_id() OR (organization_id IS NULL AND user_id = auth.uid())))', loop_table || '_staff_insert', loop_table);
      EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING (public.is_my_account_active() AND (organization_id = public.get_my_org_id() OR (organization_id IS NULL AND user_id = auth.uid()))) WITH CHECK (organization_id = public.get_my_org_id() OR (organization_id IS NULL AND user_id = auth.uid()))', loop_table || '_staff_update', loop_table);
      EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING (public.is_my_account_active() AND public.has_staff_permission(''delete_records'') AND (organization_id = public.get_my_org_id() OR (organization_id IS NULL AND user_id = auth.uid())))', loop_table || '_staff_delete', loop_table);
    END IF;
  END LOOP;
END $$;

-- Organization and settings visibility follows membership, while only owners
-- or users with manage_settings can change sensitive settings.
ALTER TABLE public.organizations ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS staff_organizations_select ON public.organizations;
DROP POLICY IF EXISTS staff_organizations_update ON public.organizations;
CREATE POLICY staff_organizations_select ON public.organizations FOR SELECT TO authenticated USING (id = public.get_my_org_id());
CREATE POLICY staff_organizations_update ON public.organizations FOR UPDATE TO authenticated USING (id = public.get_my_org_id() AND public.has_staff_permission('manage_settings')) WITH CHECK (id = public.get_my_org_id());

ALTER TABLE public.user_profiles ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS staff_profiles_select ON public.user_profiles;
DROP POLICY IF EXISTS staff_profiles_update_self ON public.user_profiles;
CREATE POLICY staff_profiles_select ON public.user_profiles FOR SELECT TO authenticated USING (organization_id IS NOT NULL AND organization_id = public.get_my_org_id());
CREATE POLICY staff_profiles_update_self ON public.user_profiles FOR UPDATE TO authenticated USING (organization_id = public.get_my_org_id() AND (id = auth.uid() OR public.has_staff_permission('manage_users'))) WITH CHECK (organization_id = public.get_my_org_id() AND (id = auth.uid() OR public.has_staff_permission('manage_users')));

ALTER TABLE public.organization_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS staff_settings_select ON public.organization_settings;
DROP POLICY IF EXISTS staff_settings_insert ON public.organization_settings;
DROP POLICY IF EXISTS staff_settings_update ON public.organization_settings;
CREATE POLICY staff_settings_select ON public.organization_settings FOR SELECT TO authenticated USING (organization_id = public.get_my_org_id() OR user_id = auth.uid() OR user_id IN (SELECT owner_id FROM public.organizations WHERE id = public.get_my_org_id()));
CREATE POLICY staff_settings_insert ON public.organization_settings FOR INSERT TO authenticated WITH CHECK (public.has_staff_permission('manage_settings') AND (organization_id = public.get_my_org_id() OR user_id = auth.uid()));
CREATE POLICY staff_settings_update ON public.organization_settings FOR UPDATE TO authenticated USING (public.has_staff_permission('manage_settings') AND (organization_id = public.get_my_org_id() OR user_id = auth.uid())) WITH CHECK (organization_id = public.get_my_org_id() OR user_id = auth.uid());

GRANT EXECUTE ON FUNCTION public.get_my_org_id() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_my_account_active() TO authenticated;
GRANT EXECUTE ON FUNCTION public.has_staff_permission(TEXT) TO authenticated;
NOTIFY pgrst, 'reload schema';
