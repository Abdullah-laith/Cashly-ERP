-- The system follows the kind of shop: dishes and services that carry no counted stock,
-- and restaurant orders (in the hall, takeaway, delivery, with a table number).

-- Rewrites one passage of an existing function and stops if that passage is not there exactly as expected.
create function pg_temp.patch(fn regprocedure, was text, becomes text, times int default 1) returns void language plpgsql as $$
declare src text := replace(pg_get_functiondef(fn), E'\r', ''); found int;
begin
  found := (length(src) - length(replace(src, was, ''))) / length(was);
  if found <> times then raise exception 'patch %: found % times: %', fn, found, left(was, 90); end if;
  execute replace(src, was, becomes);
end $$;

-- 1. Columns ------------------------------------------------------------------------------------------
-- features: only what the owner changed from the defaults of the shop type, e.g. {"orders": true}.
alter table public.organization_settings add column features jsonb not null default '{}'
  check (jsonb_typeof(features) = 'object' and pg_column_size(features) < 2000);
alter table public.products add column no_stock boolean not null default false;
alter table public.invoices add column order_type text check (order_type in ('dine_in', 'takeaway', 'delivery')),
  add column table_no text check (char_length(table_no) between 1 and 20);
grant select (no_stock), insert (no_stock), update (no_stock) on public.products to authenticated;

create or replace view public.products_costed with (security_invoker = true, security_barrier = true) as
  select t.id, t.name, t.sku, t.category, c.buy_price, t.sell_price, t.quantity, t.min_quantity, t.created_at, t.organization_id,
    c.cost_price, t.code, t.min_stock_level, t.wholesale_price, t.user_id, t.deleted_at, t.deleted_by, t.supplier_id, t.supplier_name,
    t.min_stock, t.notes, t.unit, t.image_path, t.carton_size, t.dozen_enabled, t.expiry_date, t.by_weight, t.no_stock
  from public.products t left join public.product_costs() c(id, buy_price, cost_price) on c.id = t.id;

-- 2. A dish has no count: its stock stays zero whatever sells it or gives it back ----------------------
create function public.is_no_stock(p_product uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select no_stock from public.products where id = p_product), false)
$$;
create function public.pin_no_stock() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if public.is_no_stock(new.product_id) then new.quantity := 0; end if;
  return new;
end $$;
create function public.product_no_stock() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_when = 'BEFORE' then new.quantity := 0; return new; end if;
  update public.product_warehouse_stock set quantity = 0 where product_id = new.id and quantity <> 0;
  return null;
end $$;
revoke all on function public.is_no_stock(uuid), public.pin_no_stock(), public.product_no_stock() from public, anon, authenticated;

create trigger pin_no_stock before insert or update of quantity on public.product_warehouse_stock for each row
  when (new.quantity <> 0) execute function public.pin_no_stock();
create trigger product_no_stock before insert or update on public.products for each row
  when (new.no_stock and new.quantity is distinct from 0) execute function public.product_no_stock();
create trigger product_no_stock_on after update of no_stock on public.products for each row
  when (new.no_stock and not old.no_stock) execute function public.product_no_stock();

-- 3. Every place that refuses a sale when the shelf is short lets a dish through -----------------------
select pg_temp.patch('public.create_sale_atomic__impl(jsonb)', 'IF NOT FOUND OR COALESCE(stock_row.quantity, 0) < requested THEN',
  'IF NOT product_row.no_stock AND (NOT FOUND OR COALESCE(stock_row.quantity, 0) < requested) THEN');
select pg_temp.patch('public.edit_invoice_atomic__impl(uuid,jsonb)', 'IF NOT FOUND THEN RAISE EXCEPTION ''الكمية غير متوفرة لتعديل الفاتورة''',
  'IF NOT FOUND AND NOT public.is_no_stock(old_item.product_id) THEN RAISE EXCEPTION ''الكمية غير متوفرة لتعديل الفاتورة''');
select pg_temp.patch('public.edit_invoice_atomic__impl(uuid,jsonb)', 'IF NOT FOUND THEN RAISE EXCEPTION ''الكمية غير متوفرة للصنف الجديد''',
  'IF NOT FOUND AND NOT public.is_no_stock((item ->> ''product_id'')::UUID) THEN RAISE EXCEPTION ''الكمية غير متوفرة للصنف الجديد''');
select pg_temp.patch('public.restore_invoice_atomic__impl(uuid)', 'IF available < item.quantity THEN', 'IF available < item.quantity AND NOT public.is_no_stock(item.product_id) THEN');
select pg_temp.patch('public.undo_return_invoice_atomic__impl(uuid)', 'IF NOT FOUND THEN RAISE EXCEPTION ''الكمية غير كافية لإلغاء إرجاع المنتج',
  'IF NOT FOUND AND NOT public.is_no_stock(item_row.product_id) THEN RAISE EXCEPTION ''الكمية غير كافية لإلغاء إرجاع المنتج');
select pg_temp.patch('public.exchange_pos_item(uuid,uuid,uuid,numeric,uuid,numeric,numeric,numeric,numeric,numeric,boolean)', 'and quantity>=p_units)',
  'and quantity>=p_units) and not public.is_no_stock(p_product)');
select pg_temp.patch('public.return_purchase(uuid,numeric,boolean,text,uuid)', 'if not found then raise exception ''الموجود بالمخزن أقل',
  'if not found and not public.is_no_stock(buy.product_id) then raise exception ''الموجود بالمخزن أقل');
select pg_temp.patch('public.record_stock_count(uuid,uuid,uuid,numeric,numeric,numeric,text)', 'if wname is null or pname is null then raise exception ''راجع المخزن والمنتج''; end if;',
  'if wname is null or pname is null then raise exception ''راجع المخزن والمنتج''; end if;
 if public.is_no_stock(p_product) then raise exception ''هذه المادة بدون كمية وما تحتاج جرد''; end if;');

-- 4. The order travels with the invoice; an old menu can be loaded without counts ----------------------
select pg_temp.patch('public.sale_before_limits(jsonb)', 'UPDATE public.invoices SET payment_method = method, payments = parts, installments = plan,',
  'UPDATE public.invoices SET payment_method = method, payments = parts, installments = plan,
    order_type = CASE WHEN p_payload ->> ''order_type'' IN (''dine_in'', ''takeaway'', ''delivery'') THEN p_payload ->> ''order_type'' END,
    table_no = CASE WHEN p_payload ->> ''order_type'' = ''dine_in'' THEN NULLIF(left(btrim(p_payload ->> ''table_no''), 20), '''') END,');
select pg_temp.patch('public.import_catalog(uuid,uuid,jsonb)', 'dozen boolean,expiry date)', 'dozen boolean,expiry date,no_stock boolean)');
select pg_temp.patch('public.import_catalog(uuid,uuid,jsonb)', 'dozen_enabled,expiry_date,by_weight)', 'dozen_enabled,expiry_date,by_weight,no_stock)');
select pg_temp.patch('public.import_catalog(uuid,uuid,jsonb)', 'r.expiry,coalesce(r.weight,false))', 'r.expiry,coalesce(r.weight,false),coalesce(r.no_stock,false))');

notify pgrst, 'reload schema';
