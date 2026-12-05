-- Cashly: make products_costed / invoice_items_costed SECURITY INVOKER (clears the Supabase "Security Definer View"
-- linter errors). Safe to re-run. Run AFTER 20261218_cost_privacy_and_sale_cost_fix.sql.
--
-- How it works now:
--  * Views run as the querying user (security_invoker = true), so the tables' own RLS applies to every row.
--  * The user has no SELECT on the cost columns, so each view reads them through a tiny SECURITY DEFINER helper
--    that (a) checks the permission, (b) re-checks the caller's store, and returns the value or NULL.
--  * Cashiers still read every other column and get NULL for costs; no "permission denied".
--  A column added later to products / invoice_items is not readable until this file is re-run.

-- --------------------------------------------- helpers (the only definer code; each returns one value)
CREATE OR REPLACE FUNCTION public.product_cost_price(p_id UUID) RETURNS NUMERIC
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT t.cost_price FROM public.products t
  WHERE t.id = p_id AND public.is_my_account_active()
    AND (t.organization_id = public.get_my_org_id() OR (t.organization_id IS NULL AND t.user_id = auth.uid()))
    AND (public.has_staff_permission('view_cost_prices') OR public.has_staff_permission('view_reports')
         OR public.has_staff_permission('view_dashboard_profits') OR public.has_staff_permission('manage_purchases'))
$$;

CREATE OR REPLACE FUNCTION public.product_buy_price(p_id UUID) RETURNS NUMERIC
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT t.buy_price FROM public.products t
  WHERE t.id = p_id AND public.is_my_account_active()
    AND (t.organization_id = public.get_my_org_id() OR (t.organization_id IS NULL AND t.user_id = auth.uid()))
    AND (public.has_staff_permission('view_cost_prices') OR public.has_staff_permission('view_reports')
         OR public.has_staff_permission('view_dashboard_profits') OR public.has_staff_permission('manage_purchases'))
$$;

CREATE OR REPLACE FUNCTION public.invoice_item_cost_price(p_id UUID) RETURNS NUMERIC
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT t.cost_price FROM public.invoice_items t
  WHERE t.id = p_id AND public.is_my_account_active()
    AND (t.organization_id = public.get_my_org_id() OR (t.organization_id IS NULL AND t.user_id = auth.uid()))
    AND (public.has_staff_permission('view_cost_prices') OR public.has_staff_permission('view_reports')
         OR public.has_staff_permission('view_dashboard_profits') OR public.has_staff_permission('manage_purchases'))
$$;

REVOKE ALL ON FUNCTION public.product_cost_price(UUID), public.product_buy_price(UUID), public.invoice_item_cost_price(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.product_cost_price(UUID), public.product_buy_price(UUID), public.invoice_item_cost_price(UUID) TO authenticated;

-- --------------------------------------------- views + column grants
DO $do$
DECLARE r RECORD; keep TEXT; sel TEXT;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('products',      'products_costed',      ARRAY['cost_price', 'buy_price']),
    ('invoice_items', 'invoice_items_costed', ARRAY['cost_price'])
  ) AS v(tbl, vw, costs) LOOP
    CONTINUE WHEN to_regclass('public.' || r.tbl) IS NULL;
    SELECT string_agg(quote_ident(column_name), ', ' ORDER BY ordinal_position)
      INTO keep FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = r.tbl AND column_name <> ALL (r.costs);
    SELECT string_agg(CASE
             WHEN column_name = 'cost_price' AND r.tbl = 'products'      THEN 'public.product_cost_price(t.id) AS cost_price'
             WHEN column_name = 'buy_price'  AND r.tbl = 'products'      THEN 'public.product_buy_price(t.id) AS buy_price'
             WHEN column_name = 'cost_price' AND r.tbl = 'invoice_items' THEN 'public.invoice_item_cost_price(t.id) AS cost_price'
             ELSE format('t.%I', column_name) END, ', ' ORDER BY ordinal_position)
      INTO sel FROM information_schema.columns WHERE table_schema = 'public' AND table_name = r.tbl;

    EXECUTE format('DROP VIEW IF EXISTS public.%I', r.vw);
    EXECUTE format('CREATE VIEW public.%I WITH (security_invoker = true, security_barrier = true) AS SELECT %s FROM public.%I t',
                   r.vw, sel, r.tbl);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon', r.vw);
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated', r.vw);

    -- the invoker reads the table directly: every non-cost column granted, cost columns not
    EXECUTE format('REVOKE SELECT ON public.%I FROM authenticated, anon', r.tbl);
    EXECUTE format('GRANT SELECT (%s) ON public.%I TO authenticated', keep, r.tbl);
  END LOOP;
END $do$;

NOTIFY pgrst, 'reload schema';

-- Self-check:
--   SELECT relname, reloptions FROM pg_class WHERE relname IN ('products_costed', 'invoice_items_costed');
--     -> {security_invoker=true,security_barrier=true}
--   As a cashier JWT: SELECT name, sell_price, cost_price FROM products_costed;  -> rows, cost_price NULL
--                     SELECT cost_price FROM products;                             -> ERROR permission denied
--   As the owner:     SELECT name, cost_price FROM products_costed;               -> real costs
