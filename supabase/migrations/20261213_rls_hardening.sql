-- Cashly: RLS hardening (security audit item #16). Safe to re-run. Run AFTER 20261212_org_rbac_unified.sql.
--  1) currencies / exchange_rate_history had no RLS: anyone with the public anon key could edit them
--     for every store. Now: signed-in users read, only super admins write.
--  2) Store owners could set their own subscription (e.g. subscription_status = 'lifetime') straight
--     from the browser. Subscription columns can now only change via the service role (/api/admin)
--     or a super admin.

CREATE OR REPLACE FUNCTION public.is_privileged_writer()
RETURNS BOOLEAN LANGUAGE SQL STABLE SECURITY DEFINER SET search_path = public AS $$
  -- auth.uid() IS NULL = service role / SQL editor / auth triggers
  SELECT auth.uid() IS NULL
      OR COALESCE((SELECT is_super_admin FROM public.user_profiles WHERE id = auth.uid()), FALSE)
$$;
GRANT EXECUTE ON FUNCTION public.is_privileged_writer() TO authenticated;

-- ------------------------------------------- 1) shared currency tables
DO $$ DECLARE t TEXT; pol TEXT; BEGIN
  FOREACH t IN ARRAY ARRAY['currencies', 'exchange_rate_history'] LOOP
    CONTINUE WHEN to_regclass('public.' || t) IS NULL;
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    FOR pol IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = t LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', pol, t);
    END LOOP;
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (true)', t || '_read', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR ALL TO authenticated USING (public.is_privileged_writer()) WITH CHECK (public.is_privileged_writer())', t || '_admin_write', t);
  END LOOP;
END $$;

-- ------------------------------------------- 2a) organizations: subscription is admin-only
CREATE OR REPLACE FUNCTION public.guard_organization_subscription()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF public.is_privileged_writer() THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    -- a store created from the browser always starts as a normal 7-day trial
    NEW.subscription_status := 'trial';
    NEW.trial_ends_at := NOW() + INTERVAL '7 days';
    NEW.subscription_ends_at := NULL;
    NEW.plan_name := 'الباقة التجريبية';
    NEW.admin_notes := NULL;
    RETURN NEW;
  END IF;
  IF NEW.subscription_status IS DISTINCT FROM OLD.subscription_status
     OR NEW.trial_ends_at IS DISTINCT FROM OLD.trial_ends_at
     OR NEW.subscription_ends_at IS DISTINCT FROM OLD.subscription_ends_at
     OR NEW.plan_name IS DISTINCT FROM OLD.plan_name
     OR NEW.admin_notes IS DISTINCT FROM OLD.admin_notes
     OR NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN
    RAISE EXCEPTION 'not allowed to change subscription fields';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS guard_organization_subscription ON public.organizations;
CREATE TRIGGER guard_organization_subscription BEFORE INSERT OR UPDATE ON public.organizations
  FOR EACH ROW EXECUTE FUNCTION public.guard_organization_subscription();

-- ------------------------------- 2b) organization_settings: legacy copy of the same fields
-- The settings page saves whole objects, so silently keep the stored values instead of failing the save.
CREATE OR REPLACE FUNCTION public.guard_settings_subscription()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF public.is_privileged_writer() THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.subscription_status := 'trial';
    NEW.trial_ends_at := LEAST(COALESCE(NEW.trial_ends_at, NOW() + INTERVAL '7 days'), NOW() + INTERVAL '7 days');
    NEW.subscription_ends_at := NULL;
    NEW.plan_name := 'الباقة التجريبية';
    NEW.admin_notes := NULL;
  ELSE
    NEW.subscription_status := OLD.subscription_status;
    NEW.trial_ends_at := OLD.trial_ends_at;
    NEW.subscription_ends_at := OLD.subscription_ends_at;
    NEW.plan_name := OLD.plan_name;
    NEW.admin_notes := OLD.admin_notes;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS guard_settings_subscription ON public.organization_settings;
CREATE TRIGGER guard_settings_subscription BEFORE INSERT OR UPDATE ON public.organization_settings
  FOR EACH ROW EXECUTE FUNCTION public.guard_settings_subscription();

NOTIFY pgrst, 'reload schema';

-- Self-check (run in SQL editor while impersonating a normal owner, e.g. via `SET request.jwt.claims`):
--   UPDATE organizations SET subscription_status = 'lifetime' WHERE id = get_my_org_id();  -- must ERROR
--   UPDATE organization_settings SET plan_name = 'x' WHERE user_id = auth.uid() RETURNING plan_name;  -- unchanged
--   INSERT INTO currencies (code, name) VALUES ('XXX', 'x');  -- must ERROR (RLS)
