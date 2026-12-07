-- Security advisor cleanup (ticket 11). Grants and settings only; no data changes.

-- Pin search_path on the remaining invoker functions.
alter function public.cashly_tenant_match(uuid, uuid, uuid, uuid) set search_path = public;
alter function public.increment_account_balance(numeric, character varying) set search_path = public;
alter function public.get_org_id() set search_path = public;
alter function public.get_profit_report(text, text) set search_path = public;
alter function public.vouchers_default_debt_category() set search_path = public;
alter function public.voucher_cash_sign(text, text) set search_path = public;

-- Super-admin RPCs: signed-in only (they still call assert_super_admin inside).
revoke execute on function public.admin_list_organizations() from public, anon;
revoke execute on function public.admin_update_subscription(uuid, text, integer, text, text) from public, anon;
revoke execute on function public.assert_super_admin() from public, anon;

-- Trigger / event-trigger functions are never meant to be called over /rest/v1/rpc.
-- Postgres checks EXECUTE only when the trigger is created, so the triggers keep firing.
revoke execute on function public.guard_organization_subscription() from public, anon, authenticated;
revoke execute on function public.guard_settings_subscription() from public, anon, authenticated;
revoke execute on function public.guard_user_profile_update() from public, anon, authenticated;
revoke execute on function public.provision_new_account() from public, anon, authenticated;
revoke execute on function public.rls_auto_enable() from public, anon, authenticated;
revoke execute on function public.set_row_tenant() from public, anon, authenticated;
revoke execute on function public.stamp_audit_log() from public, anon, authenticated;
