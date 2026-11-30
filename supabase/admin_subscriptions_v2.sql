-- Cashly: subscription v2, signup provisioning, and lifetime support.
-- Run once in Supabase SQL Editor. Idempotent and safe for existing installations.

ALTER TABLE public.organizations
  ADD COLUMN IF NOT EXISTS owner_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS name TEXT NOT NULL DEFAULT 'Cashly',
  ADD COLUMN IF NOT EXISTS subscription_status TEXT NOT NULL DEFAULT 'trial',
  ADD COLUMN IF NOT EXISTS trial_ends_at TIMESTAMPTZ DEFAULT (NOW() + INTERVAL '7 days'),
  ADD COLUMN IF NOT EXISTS subscription_ends_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS plan_name TEXT DEFAULT 'الباقة التجريبية',
  ADD COLUMN IF NOT EXISTS admin_notes TEXT;

ALTER TABLE public.user_profiles
  ADD COLUMN IF NOT EXISTS organization_id UUID,
  ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'owner',
  ADD COLUMN IF NOT EXISTS permissions JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS is_super_admin BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS email TEXT,
  ADD COLUMN IF NOT EXISTS full_name TEXT;

DO $$
DECLARE constraint_name TEXT;
BEGIN
  FOR constraint_name IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.organizations'::regclass AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%subscription_status%'
  LOOP
    EXECUTE format('ALTER TABLE public.organizations DROP CONSTRAINT IF EXISTS %I', constraint_name);
  END LOOP;
  ALTER TABLE public.organizations ADD CONSTRAINT organizations_subscription_status_check
    CHECK (subscription_status IN ('trial', 'active', 'lifetime', 'expired', 'suspended'));
END $$;

-- Backfill every existing auth user that does not yet have a store/profile.
INSERT INTO public.organizations (owner_id, name, subscription_status, trial_ends_at, plan_name)
SELECT u.id, COALESCE(NULLIF(u.raw_user_meta_data ->> 'business_name', ''), 'Cashly'), 'trial', NOW() + INTERVAL '7 days', 'الباقة التجريبية'
FROM auth.users u
WHERE NOT EXISTS (SELECT 1 FROM public.organizations o WHERE o.owner_id = u.id);

INSERT INTO public.user_profiles (id, email, full_name, organization_id, role, is_active, is_super_admin)
SELECT u.id, u.email, COALESCE(u.raw_user_meta_data ->> 'full_name', u.email), o.id, 'owner', TRUE, FALSE
FROM auth.users u JOIN public.organizations o ON o.owner_id = u.id
ON CONFLICT (id) DO UPDATE SET
  email = COALESCE(public.user_profiles.email, EXCLUDED.email),
  organization_id = COALESCE(public.user_profiles.organization_id, EXCLUDED.organization_id),
  role = CASE WHEN public.user_profiles.is_super_admin THEN public.user_profiles.role ELSE COALESCE(public.user_profiles.role, 'owner') END;

UPDATE public.user_profiles p SET organization_id = o.id, role = CASE WHEN p.is_super_admin THEN p.role ELSE 'owner' END
FROM public.organizations o WHERE o.owner_id = p.id AND p.organization_id IS NULL;

-- Provision future signups server-side, independent of the client UI.
CREATE OR REPLACE FUNCTION public.provision_new_account()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE new_org UUID;
BEGIN
  INSERT INTO public.organizations (owner_id, name, subscription_status, trial_ends_at, plan_name)
  VALUES (NEW.id, COALESCE(NULLIF(NEW.raw_user_meta_data ->> 'business_name', ''), 'Cashly'), 'trial', NOW() + INTERVAL '7 days', 'الباقة التجريبية')
  ON CONFLICT DO NOTHING RETURNING id INTO new_org;
  SELECT id INTO new_org FROM public.organizations WHERE owner_id = NEW.id LIMIT 1;
  INSERT INTO public.user_profiles (id, email, full_name, organization_id, role, is_active, is_super_admin)
  VALUES (NEW.id, NEW.email, COALESCE(NEW.raw_user_meta_data ->> 'full_name', NEW.email), new_org, 'owner', TRUE, FALSE)
  ON CONFLICT (id) DO UPDATE SET email = COALESCE(public.user_profiles.email, EXCLUDED.email), organization_id = COALESCE(public.user_profiles.organization_id, EXCLUDED.organization_id);
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS provision_new_account ON auth.users;
CREATE TRIGGER provision_new_account AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.provision_new_account();

-- Keep the legacy settings view synchronized with the organization record.
UPDATE public.organization_settings s SET organization_id = o.id, subscription_status = o.subscription_status, trial_ends_at = o.trial_ends_at, subscription_ends_at = o.subscription_ends_at, plan_name = o.plan_name, admin_notes = o.admin_notes
FROM public.organizations o WHERE o.owner_id = s.user_id;

NOTIFY pgrst, 'reload schema';
