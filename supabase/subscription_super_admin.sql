-- Cashly: secure subscription management and super-admin RPCs.
-- Safe to run repeatedly in Supabase SQL Editor.

CREATE TABLE IF NOT EXISTS public.organizations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT 'Cashly',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.organizations
  ADD COLUMN IF NOT EXISTS owner_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS name TEXT,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS subscription_status TEXT DEFAULT 'trial',
  ADD COLUMN IF NOT EXISTS trial_ends_at TIMESTAMPTZ DEFAULT (NOW() + INTERVAL '7 days'),
  ADD COLUMN IF NOT EXISTS subscription_ends_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS plan_name TEXT DEFAULT 'الباقة التجريبية',
  ADD COLUMN IF NOT EXISTS admin_notes TEXT;

ALTER TABLE IF EXISTS public.organization_settings
  ADD COLUMN IF NOT EXISTS subscription_ends_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS plan_name TEXT DEFAULT 'الباقة التجريبية',
  ADD COLUMN IF NOT EXISTS admin_notes TEXT;

ALTER TABLE public.organizations
  ALTER COLUMN subscription_status SET DEFAULT 'trial',
  ALTER COLUMN trial_ends_at SET DEFAULT (NOW() + INTERVAL '7 days'),
  ALTER COLUMN plan_name SET DEFAULT 'الباقة التجريبية';

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'organizations_subscription_status_check') THEN
    ALTER TABLE public.organizations ADD CONSTRAINT organizations_subscription_status_check
      CHECK (subscription_status IN ('trial', 'active', 'expired', 'suspended'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.user_profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT,
  full_name TEXT,
  is_super_admin BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE public.user_profiles ADD COLUMN IF NOT EXISTS email TEXT;
ALTER TABLE public.user_profiles ADD COLUMN IF NOT EXISTS full_name TEXT;
ALTER TABLE public.user_profiles ADD COLUMN IF NOT EXISTS is_super_admin BOOLEAN NOT NULL DEFAULT FALSE;

-- Bridge the current one-settings-row-per-user installation into organizations.
INSERT INTO public.organizations (owner_id, name, created_at, trial_ends_at, subscription_status, plan_name)
SELECT s.user_id, COALESCE(NULLIF(s.business_name, ''), 'Cashly'), COALESCE(s.created_at, NOW()),
       COALESCE(s.trial_ends_at, COALESCE(s.created_at, NOW()) + INTERVAL '7 days'),
       CASE WHEN s.subscription_status IN ('active','expired','suspended') THEN s.subscription_status ELSE 'trial' END,
       CASE WHEN s.subscription_status = 'active' THEN 'الاشتراك المدفوع' ELSE 'الباقة التجريبية' END
FROM public.organization_settings s
WHERE s.user_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM public.organizations o WHERE o.owner_id = s.user_id);

UPDATE public.organizations SET name = COALESCE(NULLIF(name, ''), 'Cashly');
UPDATE public.organizations SET trial_ends_at = created_at + INTERVAL '7 days' WHERE trial_ends_at IS NULL;
UPDATE public.organizations SET plan_name = 'الباقة التجريبية' WHERE plan_name IS NULL;

INSERT INTO public.user_profiles (id, email, full_name)
SELECT u.id, u.email, COALESCE(u.raw_user_meta_data ->> 'full_name', u.email)
FROM auth.users u ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email;

ALTER TABLE public.organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_profiles ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "users read own organization" ON public.organizations;
CREATE POLICY "users read own organization" ON public.organizations FOR SELECT TO authenticated USING (owner_id = auth.uid());
DROP POLICY IF EXISTS "users read own profile" ON public.user_profiles;
CREATE POLICY "users read own profile" ON public.user_profiles FOR SELECT TO authenticated USING (id = auth.uid());

CREATE OR REPLACE FUNCTION public.assert_super_admin()
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (SELECT 1 FROM public.user_profiles WHERE id = auth.uid() AND is_super_admin = TRUE) THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_list_organizations()
RETURNS TABLE (
  id UUID, organization_name TEXT, owner_email TEXT, owner_name TEXT,
  subscription_status TEXT, trial_ends_at TIMESTAMPTZ, subscription_ends_at TIMESTAMPTZ,
  plan_name TEXT, created_at TIMESTAMPTZ, admin_notes TEXT, invoice_count BIGINT, product_count BIGINT
) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.assert_super_admin();
  RETURN QUERY
  SELECT o.id, o.name, p.email, p.full_name, o.subscription_status, o.trial_ends_at,
         o.subscription_ends_at, o.plan_name, o.created_at, o.admin_notes,
         COALESCE((SELECT COUNT(*) FROM public.invoices i WHERE i.user_id = o.owner_id OR i.organization_id = o.id), 0),
         COALESCE((SELECT COUNT(*) FROM public.products pr WHERE pr.user_id = o.owner_id OR pr.organization_id = o.id), 0)
  FROM public.organizations o LEFT JOIN public.user_profiles p ON p.id = o.owner_id
  ORDER BY o.created_at DESC;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_update_subscription(
  p_org_id UUID, p_action TEXT, p_days INTEGER DEFAULT 30,
  p_plan_name TEXT DEFAULT NULL, p_notes TEXT DEFAULT NULL
) RETURNS public.organizations LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE result public.organizations;
BEGIN
  PERFORM public.assert_super_admin();
  IF p_days IS NULL OR p_days < 1 OR p_days > 3660 THEN RAISE EXCEPTION 'Invalid days'; END IF;
  IF p_action = 'activate' THEN
    UPDATE public.organizations SET subscription_status = 'active',
      subscription_ends_at = GREATEST(NOW(), COALESCE(subscription_ends_at, NOW())) + make_interval(days => p_days),
      plan_name = COALESCE(p_plan_name, plan_name), admin_notes = COALESCE(p_notes, admin_notes) WHERE id = p_org_id;
    UPDATE public.organization_settings s SET subscription_status = 'active',
      subscription_ends_at = o.subscription_ends_at, plan_name = o.plan_name, admin_notes = o.admin_notes
    FROM public.organizations o WHERE o.id = p_org_id AND s.user_id = o.owner_id;
  ELSIF p_action = 'extend_trial' THEN
    UPDATE public.organizations SET subscription_status = 'trial',
      trial_ends_at = GREATEST(NOW(), COALESCE(trial_ends_at, NOW())) + make_interval(days => p_days),
      plan_name = COALESCE(p_plan_name, plan_name), admin_notes = COALESCE(p_notes, admin_notes) WHERE id = p_org_id;
    UPDATE public.organization_settings s SET subscription_status = 'trial',
      trial_ends_at = o.trial_ends_at, plan_name = o.plan_name, admin_notes = o.admin_notes
    FROM public.organizations o WHERE o.id = p_org_id AND s.user_id = o.owner_id;
  ELSIF p_action = 'suspend' THEN
    UPDATE public.organizations SET subscription_status = 'suspended', admin_notes = COALESCE(p_notes, admin_notes) WHERE id = p_org_id;
    UPDATE public.organization_settings s SET subscription_status = 'suspended', admin_notes = o.admin_notes
    FROM public.organizations o WHERE o.id = p_org_id AND s.user_id = o.owner_id;
  ELSIF p_action = 'update_notes' THEN
    UPDATE public.organizations SET admin_notes = p_notes WHERE id = p_org_id;
    UPDATE public.organization_settings s SET admin_notes = p_notes FROM public.organizations o WHERE o.id = p_org_id AND s.user_id = o.owner_id;
  ELSE RAISE EXCEPTION 'Unsupported action'; END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'Organization not found'; END IF;
  SELECT * INTO result FROM public.organizations WHERE id = p_org_id;
  RETURN result;
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_list_organizations() TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_update_subscription(UUID, TEXT, INTEGER, TEXT, TEXT) TO authenticated;
NOTIFY pgrst, 'reload schema';

-- One-time setup for the account owner:
-- UPDATE public.user_profiles up
-- SET is_super_admin = TRUE
-- FROM auth.users u
-- WHERE up.id = u.id AND u.email = 'YOUR_EMAIL_HERE';
