-- Cashly: (1) fix per-line cost in create_sale_atomic, (2) hide cost/profit/finance data from the API
-- for staff without the matching permission. Safe to re-run. Run AFTER 20261216 / 20261217.
--
-- (1) The sale body filled invoice_items.cost_price from `product_row`, which after the stock-check loop
--     holds only the LAST product, so every line of a multi-product invoice got that product's cost.
--     Now each line reads its own product's cost.
-- (2) * products.cost_price / buy_price and invoice_items.cost_price: direct SELECT is revoked from the API roles.
--       Read them through products_costed / invoice_items_costed, which return NULL for those columns unless
--       the user has view_cost_prices / view_reports / view_dashboard_profits / manage_purchases (owners pass).
--       Cashiers still read every other product column, sell prices, stock and warehouses.
--     * finance tables get a RESTRICTIVE SELECT policy (on top of the tenant policy).
--     NOTE: a column you add to products / invoice_items later is not readable until you re-run this file.
--     Not covered: product_warehouse_stock.avg_cost (read by SECURITY INVOKER purchase/transfer RPCs).

-- --------------------------------------------- 1) per-line sale cost
DO $do$
DECLARE r RECORD; def TEXT;
  old_txt CONSTANT TEXT := 'COALESCE(product_row.cost_price, product_row.buy_price, 0)';
  new_txt CONSTANT TEXT := '(SELECT COALESCE(pc.cost_price, pc.buy_price, 0) FROM public.products pc WHERE pc.id = product_id_value)';
BEGIN
  FOR r IN SELECT oid FROM pg_proc
           WHERE pronamespace = 'public'::regnamespace AND proname IN ('create_sale_atomic', 'create_sale_atomic__impl')
             AND prosrc LIKE '%' || old_txt || '%' LOOP
    def := replace(pg_get_functiondef(r.oid), old_txt, new_txt);
    EXECUTE def;
  END LOOP;
END $do$;

-- --------------------------------------------- 2a) cost columns behind permission-masking views
DO $do$
DECLARE r RECORD; keep TEXT; sel TEXT; tenant TEXT;
  can_see TEXT := $c$(public.has_staff_permission('view_cost_prices') OR public.has_staff_permission('view_reports')
                      OR public.has_staff_permission('view_dashboard_profits') OR public.has_staff_permission('manage_purchases'))$c$;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('products',      'products_costed',      ARRAY['cost_price', 'buy_price']),
    ('invoice_items', 'invoice_items_costed', ARRAY['cost_price'])
  ) AS v(tbl, vw, costs) LOOP
    CONTINUE WHEN to_regclass('public.' || r.tbl) IS NULL;
    SELECT string_agg(quote_ident(column_name), ', ' ORDER BY ordinal_position)
      INTO keep FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = r.tbl AND column_name <> ALL (r.costs);
    SELECT string_agg(CASE WHEN column_name = ANY (r.costs)
                           THEN format('CASE WHEN %s THEN t.%I END AS %I', can_see, column_name, column_name)
                           ELSE format('t.%I', column_name) END, ', ' ORDER BY ordinal_position)
      INTO sel FROM information_schema.columns WHERE table_schema = 'public' AND table_name = r.tbl;
    tenant := '(t.organization_id = public.get_my_org_id() OR (t.organization_id IS NULL AND t.user_id = auth.uid()))';

    EXECUTE format('DROP VIEW IF EXISTS public.%I', r.vw);
    EXECUTE format('CREATE VIEW public.%I WITH (security_barrier = true) AS SELECT %s FROM public.%I t WHERE public.is_my_account_active() AND %s',
                   r.vw, sel, r.tbl, tenant);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon', r.vw);
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated', r.vw);

    -- table-level SELECT off, every non-cost column back on (RLS still applies to the table itself)
    EXECUTE format('REVOKE SELECT ON public.%I FROM authenticated, anon', r.tbl);
    EXECUTE format('GRANT SELECT (%s) ON public.%I TO authenticated', keep, r.tbl);
  END LOOP;
END $do$;

-- --------------------------------------------- 2b) finance tables: reads need a finance-related permission
DO $do$
DECLARE r RECORD;
  fin  TEXT := $p$public.has_staff_permission('manage_finance') OR public.has_staff_permission('view_reports')$p$;
  sums TEXT := $p$public.has_staff_permission('manage_finance') OR public.has_staff_permission('view_reports') OR public.has_staff_permission('view_dashboard_profits') OR public.has_staff_permission('manage_purchases')$p$;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('expenses', sums), ('purchases', sums),
    ('vouchers', sums || $p$ OR public.has_staff_permission('manage_customers')$p$),
    ('accounts', fin), ('cash_closings', fin), ('installments', fin), ('installment_items', fin),
    ('chart_of_accounts', fin), ('journal_entries', fin), ('journal_entry_lines', fin), ('ledger', fin)
  ) AS v(t, perm) LOOP
    CONTINUE WHEN to_regclass('public.' || r.t) IS NULL;
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', r.t || '_fin_read', r.t);
    EXECUTE format('CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR SELECT TO authenticated USING (%s)', r.t || '_fin_read', r.t, r.perm);
  END LOOP;
END $do$;

NOTIFY pgrst, 'reload schema';

-- Self-check (SQL editor, as a cashier JWT):
--   SELECT cost_price FROM products_costed LIMIT 1;   -> NULL;   SELECT name, sell_price, quantity FROM products_costed -> rows
--   SELECT cost_price FROM products LIMIT 1;           -> ERROR permission denied
--   SELECT count(*) FROM expenses;                     -> 0
--   Sale with 2 products of different cost -> invoice_items.cost_price differs per line.
