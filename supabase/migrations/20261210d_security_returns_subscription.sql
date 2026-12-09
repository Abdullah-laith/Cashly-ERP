-- Security fixes: duplicate return lines, server-side subscription gate, unused legacy RPCs.

-- 1. The same invoice line listed twice passed per-line validation and was refunded twice.
DO $do$
DECLARE
  def text := pg_get_functiondef('public.return_invoice_items_atomic(uuid,jsonb,text,boolean)'::regprocedure);
  marker text := $m$IF jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN RAISE EXCEPTION 'اختر الكميات المراد إرجاعها'; END IF;$m$;
BEGIN
  IF position('بند مكرر' IN def) > 0 THEN RETURN; END IF;
  IF position(marker IN def) = 0 THEN RAISE EXCEPTION 'return_invoice_items_atomic changed; patch by hand'; END IF;
  EXECUTE replace(def, marker, marker || E'\n  IF (SELECT count(*) <> count(DISTINCT r ->> ''item_id'') FROM jsonb_array_elements(p_items) r) THEN RAISE EXCEPTION ''بند مكرر في طلب الإرجاع''; END IF;');
END $do$;

-- 2. Same rule as lib/admin-status.ts getEffectiveStatus. Statement-level, so it also covers
--    SECURITY DEFINER RPCs. Service role / admin API (auth.uid() IS NULL) is never blocked.
CREATE OR REPLACE FUNCTION public.assert_subscription_active()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE org uuid;
BEGIN
  IF auth.uid() IS NULL THEN RETURN NULL; END IF;
  IF COALESCE((SELECT is_super_admin FROM public.user_profiles WHERE id = auth.uid()), FALSE) THEN RETURN NULL; END IF;
  org := public.get_my_org_id();
  IF org IS NULL THEN RETURN NULL; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = org AND (
       o.subscription_status = 'lifetime'
    OR (o.subscription_status = 'active' AND (o.subscription_ends_at IS NULL OR o.subscription_ends_at > now()))
    OR (o.subscription_status = 'trial' AND (o.trial_ends_at IS NULL OR o.trial_ends_at > now())))) THEN
    RAISE EXCEPTION 'انتهى اشتراك المتجر، تواصل مع الدعم للتفعيل' USING ERRCODE = '42501';
  END IF;
  RETURN NULL;
END $function$;
REVOKE EXECUTE ON FUNCTION public.assert_subscription_active() FROM PUBLIC, anon, authenticated;

DO $do$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['invoices','invoice_items','purchases','vouchers','expenses','products',
    'product_warehouse_stock','customers','suppliers','treasuries','warehouses','cash_closings'] LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('DROP TRIGGER IF EXISTS subscription_gate ON public.%I', t);
      EXECUTE format('CREATE TRIGGER subscription_gate BEFORE INSERT OR UPDATE OR DELETE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.assert_subscription_active()', t);
    END IF;
  END LOOP;
END $do$;

-- 3. Legacy RPCs the app no longer calls; they bypass the current money/stock paths.
DROP FUNCTION IF EXISTS public.return_invoice(uuid);
DROP FUNCTION IF EXISTS public.return_invoice(uuid, text, text, boolean);
DROP FUNCTION IF EXISTS public.undo_return(uuid);
DROP FUNCTION IF EXISTS public.create_invoice_with_stock(jsonb, jsonb);
DROP FUNCTION IF EXISTS public.create_invoice_with_stock(jsonb, jsonb, uuid);
DROP FUNCTION IF EXISTS public.increment_account_balance(numeric, character varying);
