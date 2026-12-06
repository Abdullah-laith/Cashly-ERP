-- Cashly: cashier QA follow-ups. Safe to re-run. Run in the Supabase SQL Editor AFTER 20261221.
--  1) Staff accounts no longer get their own (phantom) organization. /api/staff/create now sends
--     user_metadata.staff = true; the profile and store link are written by that route.
--     Before this, every staff user owned an empty "Cashly" organization (and, after 20261221, its own
--     default cash box + warehouse).
--  2) vouchers: a cashier (manage_customers) could read every voucher, expenses included. The customers
--     permission now only reveals receipts (debt payments shown in a customer's statement).

-- --------------------------------------------- 1) no organization for staff signups
CREATE OR REPLACE FUNCTION public.provision_new_account()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE new_org UUID;
BEGIN
  IF COALESCE(NEW.raw_user_meta_data ->> 'staff', '') = 'true' THEN RETURN NEW; END IF;
  INSERT INTO public.organizations (owner_id, name, subscription_status, trial_ends_at, plan_name)
  VALUES (NEW.id, COALESCE(NULLIF(NEW.raw_user_meta_data ->> 'business_name', ''), 'Cashly'), 'trial', NOW() + INTERVAL '7 days', 'الباقة التجريبية')
  ON CONFLICT DO NOTHING RETURNING id INTO new_org;
  SELECT id INTO new_org FROM public.organizations WHERE owner_id = NEW.id LIMIT 1;
  INSERT INTO public.user_profiles (id, email, full_name, organization_id, role, is_active, is_super_admin)
  VALUES (NEW.id, NEW.email, COALESCE(NEW.raw_user_meta_data ->> 'full_name', NEW.email), new_org, 'owner', TRUE, FALSE)
  ON CONFLICT (id) DO UPDATE SET email = COALESCE(public.user_profiles.email, EXCLUDED.email), organization_id = COALESCE(public.user_profiles.organization_id, EXCLUDED.organization_id);
  RETURN NEW;
END $$;

-- --------------------------------------------- 2) vouchers: customers permission sees receipts only
DROP POLICY IF EXISTS vouchers_fin_read ON public.vouchers;
CREATE POLICY vouchers_fin_read ON public.vouchers AS RESTRICTIVE FOR SELECT TO authenticated USING (
  public.has_staff_permission('manage_finance') OR public.has_staff_permission('view_reports')
  OR public.has_staff_permission('view_dashboard_profits') OR public.has_staff_permission('manage_purchases')
  OR (public.has_staff_permission('manage_customers') AND type = 'receipt')
);

NOTIFY pgrst, 'reload schema';

-- --------------------------------------------- 3) OPTIONAL cleanup of existing phantom organizations
-- Review first; run the DELETEs only if the SELECT lists nothing but empty "Cashly" orgs owned by staff.
-- An org qualifies only if its owner is a staff member of ANOTHER organization and it holds no business data.
--
-- SELECT o.id, o.name, p.email, p.role FROM public.organizations o
-- JOIN public.user_profiles p ON p.id = o.owner_id
-- WHERE p.role <> 'owner' AND p.organization_id IS NOT NULL AND p.organization_id <> o.id
--   AND NOT EXISTS (SELECT 1 FROM public.invoices i  WHERE i.organization_id = o.id)
--   AND NOT EXISTS (SELECT 1 FROM public.products x  WHERE x.organization_id = o.id)
--   AND NOT EXISTS (SELECT 1 FROM public.customers c WHERE c.organization_id = o.id);
--
-- WITH phantom AS (<the SELECT above, returning only o.id>)
-- DELETE FROM public.treasuries WHERE organization_id IN (SELECT id FROM phantom);
-- (repeat for public.warehouses, then: DELETE FROM public.organizations WHERE id IN (SELECT id FROM phantom);)
