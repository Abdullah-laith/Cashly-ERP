-- Security fixes (identity): close the self-insert super-admin path and protect owner accounts.

-- 1. Profiles are created only by provision_new_account (definer) and the service-role staff API.
DROP POLICY IF EXISTS user_profiles_insert_self ON public.user_profiles;
REVOKE INSERT ON public.user_profiles FROM authenticated, anon;

-- 2. "staff" marker must come from app_metadata (server-only), not user-editable user_metadata.
CREATE OR REPLACE FUNCTION public.provision_new_account()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE new_org UUID;
BEGIN
  IF COALESCE(NEW.raw_app_meta_data ->> 'staff', '') = 'true' THEN RETURN NEW; END IF;
  INSERT INTO public.organizations (owner_id, name, subscription_status, trial_ends_at, plan_name)
  VALUES (NEW.id, COALESCE(NULLIF(NEW.raw_user_meta_data ->> 'business_name', ''), 'Cashly'), 'trial', NOW() + INTERVAL '7 days', 'الباقة التجريبية')
  ON CONFLICT DO NOTHING RETURNING id INTO new_org;
  SELECT id INTO new_org FROM public.organizations WHERE owner_id = NEW.id LIMIT 1;
  INSERT INTO public.user_profiles (id, email, full_name, organization_id, role, is_active, is_super_admin)
  VALUES (NEW.id, NEW.email, COALESCE(NEW.raw_user_meta_data ->> 'full_name', NEW.email), new_org, 'owner', TRUE, FALSE)
  ON CONFLICT (id) DO UPDATE SET email = COALESCE(public.user_profiles.email, EXCLUDED.email), organization_id = COALESCE(public.user_profiles.organization_id, EXCLUDED.organization_id);
  RETURN NEW;
END $function$;

-- 3. A missing permission key no longer falls through to "owns an org"; inactive staff get nothing.
--    The owned-org fallback applies only when the caller has no profile row at all.
CREATE OR REPLACE FUNCTION public.has_staff_permission(permission_name text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
  SELECT COALESCE(
    (SELECT COALESCE(is_super_admin, FALSE)
            OR (COALESCE(is_active, FALSE) AND (role IN ('owner','admin')
                OR COALESCE(permissions ->> permission_name, '') = 'true'))
     FROM public.user_profiles WHERE id = auth.uid()),
    EXISTS (SELECT 1 FROM public.organizations WHERE owner_id = auth.uid())
  )
$function$;

-- 4. Only the org owner (or super admin) may touch owner/admin accounts or grant those roles.
CREATE OR REPLACE FUNCTION public.guard_user_profile_update()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE is_boss boolean;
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
  IF NEW.id <> auth.uid() THEN
    is_boss := COALESCE((SELECT is_super_admin FROM public.user_profiles WHERE id = auth.uid()), FALSE)
      OR EXISTS (SELECT 1 FROM public.organizations WHERE id = OLD.organization_id AND owner_id = auth.uid());
    IF NOT is_boss AND (OLD.role IN ('owner','admin') OR NEW.role IN ('owner','admin')) THEN
      RAISE EXCEPTION 'only the owner can manage owner or admin accounts';
    END IF;
  END IF;
  RETURN NEW;
END $function$;
