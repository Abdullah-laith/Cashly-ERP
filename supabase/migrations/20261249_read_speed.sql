-- Read speed. Same rows, same columns, same permissions.

-- 1. Permission helpers in the row policies ran once per row. Inside (select ...) Postgres runs them once per query.
--    Safe to run twice: helpers already inside a select are skipped.
do $$
declare
  p record;
  pattern constant text := '(?<!SELECT )\m(is_my_account_active|get_my_org_id|get_org_id|is_manager_or_above|is_privileged_writer|controls_owner|controls_reviewer|can_review_invoice_edits|has_staff_permission|auth\.uid)\(((?:''[a-z_]+''::text)?)\)';
begin
  for p in select tablename, policyname, qual, with_check from pg_policies where schemaname = 'public'
      and (qual ~ pattern or with_check ~ pattern) loop
    execute format('alter policy %I on public.%I%s%s', p.policyname, p.tablename,
      case when p.qual is not null then ' using (' || regexp_replace(p.qual, pattern, '(select \1(\2))', 'g') || ')' else '' end,
      case when p.with_check is not null then ' with check (' || regexp_replace(p.with_check, pattern, '(select \1(\2))', 'g') || ')' else '' end);
  end loop;
end $$;

-- 2. The cost views looked every product up again and checked the permission up to ten times per row.
--    Now the permission is checked once and the costs are read in one pass.
create or replace function public.product_costs()
returns table (id uuid, buy_price numeric, cost_price numeric)
language sql stable security definer set search_path to 'public' rows 1000 as $$
  select t.id, t.buy_price, t.cost_price from public.products t
  where (select public.is_my_account_active())
    and (select public.has_staff_permission('view_cost_prices'))
    and (t.organization_id = (select public.get_my_org_id())
         or (t.organization_id is null and t.user_id = (select auth.uid())))
$$;
create or replace function public.stock_costs()
returns table (product_id uuid, warehouse_id uuid, avg_cost numeric)
language sql stable security definer set search_path to 'public' rows 1000 as $$
  select t.product_id, t.warehouse_id, t.avg_cost from public.product_warehouse_stock t
  where (select public.is_my_account_active())
    and (select public.has_staff_permission('view_cost_prices'))
    and (t.organization_id = (select public.get_my_org_id())
         or (t.organization_id is null and t.user_id = (select auth.uid())))
$$;
create or replace function public.invoice_item_costs()
returns table (id uuid, cost_price numeric)
language sql stable security definer set search_path to 'public' rows 1000 as $$
  select t.id, t.cost_price from public.invoice_items t
  where (select public.is_my_account_active())
    and (select public.has_staff_permission('view_cost_prices'))
    and (t.organization_id = (select public.get_my_org_id())
         or (t.organization_id is null and t.user_id = (select auth.uid())))
$$;
revoke all on function public.product_costs(), public.stock_costs(), public.invoice_item_costs() from public, anon;
grant execute on function public.product_costs(), public.stock_costs(), public.invoice_item_costs() to authenticated, service_role;

create or replace view public.products_costed with (security_invoker = true, security_barrier = true) as
select t.id, t.name, t.sku, t.category, c.buy_price, t.sell_price, t.quantity, t.min_quantity, t.created_at,
       t.organization_id, c.cost_price, t.code, t.min_stock_level, t.wholesale_price, t.user_id, t.deleted_at,
       t.deleted_by, t.supplier_id, t.supplier_name, t.min_stock, t.notes, t.unit, t.image_path,
       t.carton_size, t.dozen_enabled, t.expiry_date
from public.products t left join public.product_costs() c on c.id = t.id;

create or replace view public.product_warehouse_stock_costed with (security_invoker = true, security_barrier = true) as
select s.product_id, s.warehouse_id, s.quantity, c.avg_cost, s.user_id, s.organization_id, s.created_at
from public.product_warehouse_stock s
left join public.stock_costs() c on c.product_id = s.product_id and c.warehouse_id = s.warehouse_id;

create or replace view public.invoice_items_costed with (security_invoker = true, security_barrier = true) as
select t.id, t.invoice_id, t.product_id, t.quantity, t.price, t.user_id, c.cost_price, t.organization_id
from public.invoice_items t left join public.invoice_item_costs() c on c.id = t.id;
