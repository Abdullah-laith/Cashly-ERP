-- Cashly: trustworthy audit log (security audit item #25). Safe to re-run.
-- Run AFTER 20261214_staff_permissions_rls.sql (which already removed UPDATE on audit_logs).
--  * the database stamps who/which store on every row written from the browser, so a member can't
--    forge entries in someone else's name (user_id / user_name / organization_id were client-supplied);
--  * reading the log needs view_audit_logs (it was readable by every member);
--  * nobody can delete log rows from the browser (delete_records used to allow it).
-- Rows written by the service role (/api/staff, /api/admin) keep the values the server sets.

CREATE OR REPLACE FUNCTION public.stamp_audit_log()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL THEN RETURN NEW; END IF;
  NEW.user_id := auth.uid();
  NEW.organization_id := public.get_my_org_id();
  NEW.user_name := COALESCE(
    (SELECT NULLIF(full_name, '') FROM public.user_profiles WHERE id = auth.uid()),
    (SELECT email FROM auth.users WHERE id = auth.uid()),
    'مستخدم');
  NEW.created_at := NOW();
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS stamp_audit_log ON public.audit_logs;
CREATE TRIGGER stamp_audit_log BEFORE INSERT ON public.audit_logs
  FOR EACH ROW EXECUTE FUNCTION public.stamp_audit_log();

DROP POLICY IF EXISTS audit_logs_org_select ON public.audit_logs;
DROP POLICY IF EXISTS audit_logs_org_delete ON public.audit_logs;
DROP POLICY IF EXISTS audit_logs_org_update ON public.audit_logs;
CREATE POLICY audit_logs_org_select ON public.audit_logs FOR SELECT TO authenticated
  USING (public.is_my_account_active() AND organization_id = public.get_my_org_id()
         AND public.has_staff_permission('view_audit_logs'));

NOTIFY pgrst, 'reload schema';

-- Self-check:
--   SELECT policyname, cmd FROM pg_policies WHERE tablename = 'audit_logs';  -- only SELECT + INSERT
--   As a cashier: DELETE FROM audit_logs;  -> 0 rows
