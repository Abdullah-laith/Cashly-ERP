-- Selling by weight (optional per store), one invoice paid in several ways, installments,
-- goods returned to a supplier, and one summary of product movement for reports and buying.

-- Rewrites one passage of an existing function and stops if that passage is not there exactly as expected.
create function pg_temp.patch(fn regprocedure, was text, becomes text, times int default 1) returns void language plpgsql as $$
declare src text := replace(pg_get_functiondef(fn), E'\r', ''); found int;
begin
  found := (length(src) - length(replace(src, was, ''))) / length(was);
  if found <> times then raise exception 'patch %: found % times: %', fn, found, left(was, 90); end if;
  execute replace(src, was, becomes);
end $$;

-- 1. Columns ------------------------------------------------------------------------------------------
drop view public.products_costed, public.invoice_items_costed, public.product_warehouse_stock_costed;
drop trigger products_sync_avg_cost on public.products;

alter table public.products alter column quantity type numeric(15,3), add column by_weight boolean not null default false,
  add constraint products_quantity_real check (quantity is distinct from 'NaN'::numeric);
alter table public.invoice_items alter column quantity type numeric(15,3),
  add constraint invoice_items_quantity_real check (quantity is distinct from 'NaN'::numeric);
alter table public.product_warehouse_stock alter column quantity type numeric(15,3);
alter table public.purchases alter column quantity type numeric(15,3);
alter table public.organization_settings add column sells_by_weight boolean not null default false,
  add column scale_value text not null default 'weight' check (scale_value in ('weight', 'price'));
-- payments: {"cash": 5000, "qi_card": 3000}. installments: [{"due": "2027-01-30", "amount": 50000}, ...].
alter table public.invoices add column payments jsonb, add column installments jsonb;

create trigger products_sync_avg_cost after update of cost_price on public.products for each row
  when (new.cost_price is not null and new.cost_price is distinct from old.cost_price and not (new.quantity is distinct from old.quantity))
  execute function public.products_sync_avg_cost();

create view public.products_costed with (security_invoker = true, security_barrier = true) as
  select t.id, t.name, t.sku, t.category, c.buy_price, t.sell_price, t.quantity, t.min_quantity, t.created_at, t.organization_id,
    c.cost_price, t.code, t.min_stock_level, t.wholesale_price, t.user_id, t.deleted_at, t.deleted_by, t.supplier_id, t.supplier_name,
    t.min_stock, t.notes, t.unit, t.image_path, t.carton_size, t.dozen_enabled, t.expiry_date, t.by_weight
  from public.products t left join public.product_costs() c(id, buy_price, cost_price) on c.id = t.id;
create view public.invoice_items_costed with (security_invoker = true, security_barrier = true) as
  select t.id, t.invoice_id, t.product_id, t.quantity, t.price, t.user_id, c.cost_price, t.organization_id
  from public.invoice_items t left join public.invoice_item_costs() c(id, cost_price) on c.id = t.id;
create view public.product_warehouse_stock_costed with (security_invoker = true, security_barrier = true) as
  select s.product_id, s.warehouse_id, s.quantity, c.avg_cost, s.user_id, s.organization_id, s.created_at
  from public.product_warehouse_stock s left join public.stock_costs() c(product_id, warehouse_id, avg_cost)
    on c.product_id = s.product_id and c.warehouse_id = s.warehouse_id;
revoke all on public.products_costed, public.invoice_items_costed, public.product_warehouse_stock_costed from anon, authenticated;
grant select on public.products_costed, public.invoice_items_costed, public.product_warehouse_stock_costed to authenticated;
grant select (by_weight), insert (by_weight), update (by_weight) on public.products to authenticated;

-- 2. Rules shared by every function that touches a quantity -------------------------------------------
-- Pieces are whole. Only a product sold by weight takes grams (three decimals).
create function public.sale_qty_ok(p_product uuid, p_qty numeric) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(p_qty = trunc(p_qty) or (p_qty = round(p_qty, 3) and (select by_weight from public.products where id = p_product)), false)
$$;
-- A weighed line is rounded to the store's smallest unit, the same way the page and the app round it.
create function public.line_total(p_price numeric, p_qty numeric) returns numeric
language sql stable security definer set search_path = '' as $$
  select case when p_qty = trunc(p_qty) then p_price * p_qty else round(p_price * p_qty,
    case when coalesce((select currency from public.organizations where id = public.get_my_org_id()), 'IQD') = 'IQD' then 0 else 2 end) end
$$;
-- How much of a refund leaves the drawer and how much goes back by card: cash first, up to the cash that came in.
create function public.refund_parts(p_payments jsonb, p_method text, p_paid numeric, p_amount numeric) returns table(how text, amount numeric)
language sql immutable set search_path = '' as $$
  with e as (select coalesce(sum(value::numeric), 0) card from jsonb_each_text(coalesce(p_payments, '{}')) where key <> 'cash'),
  c as (select case when p_payments is null then case when coalesce(p_method, 'cash') = 'cash' then p_amount else 0 end
    else least(p_amount, greatest(p_paid - e.card, 0)) end cash from e)
  select x.how, x.amount from c cross join lateral (values ('نقداً', c.cash), ('بطاقة', p_amount - c.cash)) x(how, amount) where x.amount > 0
$$;
create function public.payments_left(p_payments jsonb, p_paid numeric, p_amount numeric) returns jsonb
language sql immutable set search_path = '' as $$
  with r as (select coalesce(sum(amount) filter (where how = 'نقداً'), 0) cash, coalesce(sum(amount) filter (where how <> 'نقداً'), 0) card
    from public.refund_parts(p_payments, 'split', p_paid, p_amount)),
  part as (select key, value::numeric v, coalesce(sum(value::numeric) over (partition by key = 'cash' order by key rows between unbounded preceding and 1 preceding), 0) before
    from jsonb_each_text(p_payments)),
  rest as (select key, greatest(v - case when key = 'cash' then r.cash else greatest(r.card - before, 0) end, 0) v from part, r)
  select case when p_payments is null then null else coalesce((select jsonb_object_agg(key, v) from rest where v > 0), '{}') end
$$;
revoke all on function public.sale_qty_ok(uuid, numeric), public.line_total(numeric, numeric), public.refund_parts(jsonb, text, numeric, numeric),
  public.payments_left(jsonb, numeric, numeric) from public, anon, authenticated;

-- 3. The sale -----------------------------------------------------------------------------------------
select pg_temp.patch('public.check_sale_limits(jsonb,boolean)', 'gross:=gross+qty*price;', 'gross:=gross+public.line_total(price,qty);');
select pg_temp.patch('public.sale_before_limits(jsonb)', 'OR qty <> trunc(qty) THEN', 'OR NOT public.sale_qty_ok((line ->> ''product_id'')::UUID, qty) THEN');
select pg_temp.patch('public.sale_before_limits(jsonb)', 'subtotal := subtotal + price * qty;', 'subtotal := subtotal + public.line_total(price, qty);');
select pg_temp.patch('public.sale_before_limits(jsonb)', '  box UUID := NULLIF(p_payload ->> ''treasury_id'', '''')::UUID;
', '  box UUID := NULLIF(p_payload ->> ''treasury_id'', '''')::UUID;
  parts JSONB := CASE WHEN jsonb_typeof(p_payload -> ''payments'') = ''object'' THEN p_payload -> ''payments'' END;
  plan JSONB := CASE WHEN jsonb_typeof(p_payload -> ''installments'') = ''array'' THEN p_payload -> ''installments'' END;
');
select pg_temp.patch('public.sale_before_limits(jsonb)', '    received := LEAST(received, total);
  END IF;
', '    received := LEAST(received, total);
  END IF;
  -- One invoice paid in several ways: every part is a receipt, whatever is left is a debt.
  IF parts IS NOT NULL THEN
    IF (SELECT count(*) FROM jsonb_object_keys(parts)) < 2 OR EXISTS (SELECT 1 FROM jsonb_each(parts) e
        WHERE e.key NOT IN (''cash'', ''qi_card'', ''zain_cash'', ''balance'', ''asia_pay'', ''fib'') OR jsonb_typeof(e.value) <> ''number''
          OR NOT ((e.value #>> ''{}'')::NUMERIC > 0 AND (e.value #>> ''{}'')::NUMERIC < 1e12)) THEN RAISE EXCEPTION ''راجع تقسيم الدفع''; END IF;
    received := (SELECT sum(value::NUMERIC) FROM jsonb_each_text(parts));
    IF received > total + 0.01 OR (kind = ''cash'' AND received < total - 0.01) OR received IS DISTINCT FROM (p_payload ->> ''received_amount'')::NUMERIC THEN
      RAISE EXCEPTION ''مجموع الدفعات لا يطابق الفاتورة'';
    END IF;
    IF kind = ''cash'' THEN received := total; END IF;
    received := LEAST(received, total);
    kind := ''credit''; method := ''split'';
    IF NOT parts ? ''cash'' THEN box := NULL; END IF;
  END IF;
  IF plan IS NOT NULL THEN
    IF kind <> ''credit'' OR NOT total - received > 0 OR jsonb_array_length(plan) NOT BETWEEN 1 AND 60
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(plan) e WHERE jsonb_typeof(e -> ''amount'') IS DISTINCT FROM ''number'' OR NOT (e ->> ''amount'')::NUMERIC > 0
        OR COALESCE(e ->> ''due'', '''') !~ ''^20[0-9]{2}-[0-9]{2}-[0-9]{2}$'')
      OR abs((SELECT sum((e ->> ''amount'')::NUMERIC) FROM jsonb_array_elements(plan) e) - (total - received)) > 0.01 THEN RAISE EXCEPTION ''راجع جدول الأقساط''; END IF;
    plan := (SELECT jsonb_agg(jsonb_build_object(''due'', (e ->> ''due'')::DATE, ''amount'', (e ->> ''amount'')::NUMERIC) ORDER BY (e ->> ''due'')::DATE) FROM jsonb_array_elements(plan) e);
  END IF;
');
select pg_temp.patch('public.sale_before_limits(jsonb)', 'IF method = ''cash'' AND received > 0', 'IF (method = ''cash'' OR parts ? ''cash'') AND received > 0');
select pg_temp.patch('public.sale_before_limits(jsonb)', 'UPDATE public.invoices SET payment_method = method WHERE', 'UPDATE public.invoices SET payment_method = method, payments = parts, installments = plan,
    payment_status = CASE WHEN parts IS NULL THEN payment_status WHEN remaining_debt > 0 THEN ''partial'' ELSE ''paid'' END WHERE');
select pg_temp.patch('public.create_sale_atomic__impl(jsonb)', '  IF received_value > 0 AND payment_type_value IN (''credit'', ''آجل'', ''دين'') THEN
', '  IF received_value > 0 AND jsonb_typeof(p_payload -> ''payments'') = ''object'' THEN
    INSERT INTO public.vouchers (type, amount, treasury_id, account_id, category, description, payment_method, user_id, organization_id, applied)
    SELECT ''receipt'', part.value::NUMERIC, CASE WHEN part.key = ''cash'' THEN treasury_id_value END, created_invoice.customer_id, ''دفعة فاتورة'',
      ''دفعة من الفاتورة '' || COALESCE(created_invoice.invoice_number, ''''), CASE WHEN part.key = ''cash'' THEN ''نقداً'' ELSE part.key END,
      owner_id, org_id, jsonb_build_object(created_invoice.id, part.value::NUMERIC)
    FROM jsonb_each_text(p_payload -> ''payments'') part ORDER BY part.key;
  ELSIF received_value > 0 AND payment_type_value IN (''credit'', ''آجل'', ''دين'') THEN
');
select pg_temp.patch('public.undo_linked_voucher()', '  if old.applied is null then', '  if old.category = ''دفعة فاتورة'' then raise exception ''هذا السند جزء من دفع الفاتورة، أرجع الفاتورة نفسها''; end if;
  if old.applied is null then');

-- 4. Returns, edits and exchanges ---------------------------------------------------------------------
select pg_temp.patch('public.return_invoice_atomic__impl(uuid,text,boolean)', '    VALUES (''refund'', paid, invoice_row.customer_id, ''مرتجع'', ''إرجاع المدفوع من الفاتورة '' || COALESCE(invoice_row.invoice_number, ''''),
      CASE WHEN COALESCE(invoice_row.payment_method, ''cash'') = ''cash'' THEN ''نقداً'' ELSE ''بطاقة'' END, owner_id, org_id, ''{}'');',
'    SELECT ''refund'', part.amount, invoice_row.customer_id, ''مرتجع'', ''إرجاع المدفوع من الفاتورة '' || COALESCE(invoice_row.invoice_number, ''''),
      part.how, owner_id, org_id, ''{}'' FROM public.refund_parts(invoice_row.payments, invoice_row.payment_method, paid, paid) part;');
select pg_temp.patch('public.undo_return_invoice_atomic__impl(uuid)', '    VALUES (''receipt'', invoice_row.return_refund, invoice_row.customer_id, ''إلغاء مرتجع'', ''إلغاء إرجاع الفاتورة '' || COALESCE(invoice_row.invoice_number, ''''),
      CASE WHEN COALESCE(invoice_row.payment_method, ''cash'') = ''cash'' THEN ''نقداً'' ELSE ''بطاقة'' END, owner_id, org_id, ''{}'');',
'    SELECT ''receipt'', part.amount, invoice_row.customer_id, ''إلغاء مرتجع'', ''إلغاء إرجاع الفاتورة '' || COALESCE(invoice_row.invoice_number, ''''),
      part.how, owner_id, org_id, ''{}'' FROM public.refund_parts(invoice_row.payments, invoice_row.payment_method, invoice_row.return_refund, invoice_row.return_refund) part;');

select pg_temp.patch('public.return_invoice_items_atomic(uuid,jsonb,text,boolean)', 'qty INTEGER;', 'qty NUMERIC;');
select pg_temp.patch('public.return_invoice_items_atomic(uuid,jsonb,text,boolean)', 'remaining_units INTEGER;', 'remaining_units NUMERIC;');
select pg_temp.patch('public.return_invoice_items_atomic(uuid,jsonb,text,boolean)', '''quantity'')::INTEGER', '''quantity'')::NUMERIC', 3);
select pg_temp.patch('public.return_invoice_items_atomic(uuid,jsonb,text,boolean)', 'IF qty IS NULL OR qty <= 0 OR qty > line.quantity THEN',
  'IF qty IS NULL OR qty <= 0 OR qty > line.quantity OR (qty <> line.quantity AND NOT public.sale_qty_ok(line.product_id, qty)) THEN');
-- What stays on the invoice keeps its own rounded total, so the parts always add up.
select pg_temp.patch('public.return_invoice_items_atomic(uuid,jsonb,text,boolean)', 'gross := gross + qty * COALESCE(line.price, 0);',
  'gross := gross + public.line_total(COALESCE(line.price, 0), line.quantity) - public.line_total(COALESCE(line.price, 0), line.quantity - qty);');
select pg_temp.patch('public.return_invoice_items_atomic(uuid,jsonb,text,boolean)', 'END || qty || '' × ''', 'END || trim_scale(qty) || '' × ''');
select pg_temp.patch('public.return_invoice_items_atomic(uuid,jsonb,text,boolean)', '    refunded_amount = COALESCE(refunded_amount, 0) + refund,
', '    refunded_amount = COALESCE(refunded_amount, 0) + refund, payments = public.payments_left(payments, paid, refund),
');
select pg_temp.patch('public.return_invoice_items_atomic(uuid,jsonb,text,boolean)', '  IF refund > 0 THEN
    in_drawer :=', '  IF refund > 0 AND inv.payments IS NOT NULL THEN
    INSERT INTO public.vouchers (type, amount, account_id, category, description, payment_method, user_id, organization_id, applied)
    SELECT ''refund'', part.amount, inv.customer_id, ''مرتجع جزئي'', ''مرتجع جزئي من الفاتورة '' || COALESCE(inv.invoice_number, ''''), part.how,
      owner_id, COALESCE(inv.organization_id, org_id), ''{}'' FROM public.refund_parts(inv.payments, inv.payment_method, paid, refund) part;
  ELSIF refund > 0 THEN
    in_drawer :=');

select pg_temp.patch('public.edit_invoice_atomic__impl(uuid,jsonb)', 'WHERE NOT ((x ->> ''quantity'')::NUMERIC BETWEEN 1 AND 1000000) OR (x ->> ''quantity'')::NUMERIC <> trunc((x ->> ''quantity'')::NUMERIC)) THEN',
  'WHERE NOT COALESCE((x ->> ''quantity'')::NUMERIC > 0 AND (x ->> ''quantity'')::NUMERIC <= 1000000 AND public.sale_qty_ok((x ->> ''product_id'')::UUID, (x ->> ''quantity'')::NUMERIC), FALSE)) THEN');
select pg_temp.patch('public.edit_invoice_atomic__impl(uuid,jsonb)', 'SUM((x ->> ''quantity'')::NUMERIC * COALESCE(ii.price, p.sell_price, 0))', 'SUM(public.line_total(COALESCE(ii.price, p.sell_price, 0), (x ->> ''quantity'')::NUMERIC))');
select pg_temp.patch('public.process_invoice_correction(uuid,jsonb,jsonb,text,uuid,boolean)', '(x->>''quantity'')::numeric not between 1 and 1000000 or (x->>''quantity'')::numeric<>trunc((x->>''quantity'')::numeric)',
  'not ((x->>''quantity'')::numeric>0 and (x->>''quantity'')::numeric<=1000000) or not public.sale_qty_ok((x->>''product_id'')::uuid,(x->>''quantity'')::numeric)');
select pg_temp.patch('public.process_invoice_correction(uuid,jsonb,jsonb,text,uuid,boolean)', 'sum(price*quantity)', 'sum(public.line_total(price,quantity))');
select pg_temp.patch('public.process_invoice_correction(uuid,jsonb,jsonb,text,uuid,boolean)', 'sum((x->>''price'')::numeric*(x->>''quantity'')::numeric)', 'sum(public.line_total((x->>''price'')::numeric,(x->>''quantity'')::numeric))');

do $$
declare old regprocedure := 'public.exchange_pos_item(uuid,uuid,uuid,integer,uuid,integer,numeric,numeric,numeric,numeric,boolean)';
  src text := replace(pg_get_functiondef(old), E'\r', ''); was text; pair text[];
begin
  foreach pair slice 1 in array array[
    ['p_quantity integer', 'p_quantity numeric'], ['p_units integer', 'p_units numeric'],
    ['p_quantity not between 1 and 1000000', 'not (p_quantity>0 and p_quantity<=1000000)'],
    ['p_units not between 1 and 1000000', 'not (p_units>0 and p_units<=1000000) or not public.sale_qty_ok(p_product,p_units)'],
    ['price*p_units', 'public.line_total(price,p_units)']] loop
    was := src; src := replace(src, pair[1], pair[2]);
    if src = was then raise exception 'exchange_pos_item: % not found', pair[1]; end if;
  end loop;
  execute src;
  execute 'drop function ' || old;
end $$;
revoke all on function public.exchange_pos_item(uuid,uuid,uuid,numeric,uuid,numeric,numeric,numeric,numeric,numeric,boolean) from public, anon;
grant execute on function public.exchange_pos_item(uuid,uuid,uuid,numeric,uuid,numeric,numeric,numeric,numeric,numeric,boolean) to authenticated;

-- 5. Buying, counting and importing -------------------------------------------------------------------
select pg_temp.patch('public.create_purchase_with_stock(text,uuid,text,uuid,numeric,numeric,numeric,text,uuid)', 'AND quantity_param <> trunc(quantity_param))', 'AND NOT public.sale_qty_ok(product_id_param, quantity_param))');
select pg_temp.patch('public.record_stock_count(uuid,uuid,uuid,numeric,numeric,numeric,text)', 'round(p_count,2)<>p_count or round(p_damaged,2)<>p_damaged', 'round(p_count,3)<>p_count or round(p_damaged,3)<>p_damaged');
select pg_temp.patch('public.import_catalog(uuid,uuid,jsonb)', 'qty integer,carton integer', 'qty numeric,weight boolean,carton integer');
select pg_temp.patch('public.import_catalog(uuid,uuid,jsonb)', 'or r.qty is null or r.qty not between 0 and 1000000', 'or r.qty is null or r.qty not between 0 and 1000000 or r.qty<>round(r.qty,case when r.weight then 3 else 0 end)');
select pg_temp.patch('public.import_catalog(uuid,uuid,jsonb)', 'dozen_enabled,expiry_date)', 'dozen_enabled,expiry_date,by_weight)');
select pg_temp.patch('public.import_catalog(uuid,uuid,jsonb)', '''قطعة'',r.cost', 'case when r.weight then ''كغم'' else ''قطعة'' end,r.cost');
select pg_temp.patch('public.import_catalog(uuid,uuid,jsonb)', 'coalesce(r.dozen,false),r.expiry)', 'coalesce(r.dozen,false),r.expiry,coalesce(r.weight,false))');

create table public.purchase_returns (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id),
  user_id uuid not null,
  purchase_id uuid not null references public.purchases(id),
  supplier_id uuid references public.suppliers(id),
  product_name text,
  quantity numeric(15,3) not null check (quantity > 0),
  amount numeric(19,4) not null check (amount >= 0),
  cash boolean not null,
  note text check (length(note) <= 300),
  created_at timestamptz not null default now()
);
create index purchase_returns_org on public.purchase_returns(organization_id, created_at);
create index purchase_returns_purchase on public.purchase_returns(purchase_id);
create index purchase_returns_supplier on public.purchase_returns(supplier_id);
alter table public.purchase_returns enable row level security;
revoke all on public.purchase_returns from anon, authenticated;
grant select on public.purchase_returns to authenticated;
create policy purchase_returns_read on public.purchase_returns for select to authenticated using (
  organization_id = (select public.get_my_org_id()) and (select public.is_my_account_active())
  and (select public.has_staff_permission('manage_purchases')) and (select public.has_staff_permission('view_cost_prices')));

create function public.return_purchase(p_purchase uuid, p_quantity numeric, p_cash boolean, p_note text default null, p_request uuid default null)
returns public.purchase_returns language plpgsql security definer set search_path = '' as $$
declare org uuid := public.get_my_org_id(); who uuid := auth.uid(); buy public.purchases; done public.purchase_returns; back numeric; given numeric; value numeric;
begin
  if who is null or org is null or public.is_my_account_active() is not true or public.has_staff_permission('manage_purchases') is not true then
    raise exception 'ليس لديك صلاحية لهذه العملية' using errcode = '42501'; end if;
  if p_cash is null or length(p_note) > 300 then raise exception 'راجع بيانات الإرجاع'; end if;
  select * into buy from public.purchases where id = p_purchase and organization_id = org and deleted_at is null for update;
  if not found then raise exception 'عملية الشراء غير موجودة'; end if;
  if p_request is not null then
    select * into done from public.purchase_returns where id = p_request and organization_id = org;
    if found then
      if done.purchase_id <> p_purchase or done.quantity <> p_quantity or done.cash <> p_cash then raise exception 'رقم الإرجاع مستخدم'; end if;
      return done;
    end if;
  end if;
  select coalesce(sum(quantity), 0), coalesce(sum(amount), 0) into back, given from public.purchase_returns where purchase_id = buy.id;
  if not coalesce(p_quantity > 0 and p_quantity <= coalesce(buy.quantity, 0) - back, false)
    or (buy.product_id is not null and not public.sale_qty_ok(buy.product_id, p_quantity)) then raise exception 'كمية الإرجاع أكبر من الباقي من هذا الشراء'; end if;
  value := least(round(public.line_total(coalesce(buy.unit_cost, 0), p_quantity), 2), greatest(buy.total_cost - given, 0));
  if buy.product_id is not null then
    update public.product_warehouse_stock set quantity = quantity - p_quantity
      where product_id = buy.product_id and warehouse_id = buy.warehouse_id and organization_id = org and quantity >= p_quantity;
    if not found then raise exception 'الموجود بالمخزن أقل من الكمية اللي تريد ترجعها'; end if;
    perform public.sync_product_total(buy.product_id);
  end if;
  insert into public.purchase_returns(id, organization_id, user_id, purchase_id, supplier_id, product_name, quantity, amount, cash, note)
    values (coalesce(p_request, gen_random_uuid()), org, who, buy.id, buy.supplier_id, buy.product_name, p_quantity, value, p_cash, nullif(trim(p_note), '')) returning * into done;
  if value > 0 and p_cash then
    insert into public.vouchers(type, amount, category, description, payment_method, user_id, organization_id, applied)
      values ('receipt', value, 'مرتجع مشتريات', 'إرجاع للمورد ' || coalesce(buy.supplier_name, '') || ' · ' || coalesce(buy.product_name, ''), 'نقداً', who, org, '{}');
  elsif value > 0 then
    update public.suppliers set balance = coalesce(balance, 0) - value where id = buy.supplier_id and organization_id = org;
    if not found then raise exception 'المورد غير موجود، اختر استلام المبلغ نقداً'; end if;
  end if;
  insert into public.audit_logs(action, entity_type, entity_id, details) values ('return_purchase', 'purchase', buy.id::text,
    jsonb_strip_nulls(jsonb_build_object('supplier', buy.supplier_name, 'product', buy.product_name, 'quantity', trim_scale(p_quantity), 'total', trim_scale(value), 'reason', nullif(trim(p_note), ''))));
  return done;
end $$;
revoke all on function public.return_purchase(uuid, numeric, boolean, text, uuid) from public, anon;
grant execute on function public.return_purchase(uuid, numeric, boolean, text, uuid) to authenticated;
select pg_temp.patch('public.purchases_money_trigger()', 'IF OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL THEN PERFORM', 'IF OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL AND EXISTS (SELECT 1 FROM public.purchase_returns r WHERE r.purchase_id = OLD.id) THEN
      RAISE EXCEPTION ''رجّعت بضاعة من هذا الشراء، ما ينحذف'';
    ELSIF OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL THEN PERFORM');

-- What moved and what did not, per product: used by the slow-stock report and by the buying suggestions.
create function public.product_movement() returns table(product_id uuid, sold_30 numeric, sold_90 numeric, first_sold timestamptz, last_sold timestamptz, supplier text)
language sql stable security definer set search_path = '' as $$
  with me as materialized (select public.get_my_org_id() org, public.has_staff_permission('manage_purchases') buys
    where public.is_my_account_active() and (public.has_staff_permission('view_reports') or public.has_staff_permission('manage_purchases') or public.has_staff_permission('manage_inventory')))
  select l.product_id, coalesce(sum(l.quantity) filter (where i.created_at > now() - interval '30 days'), 0),
    coalesce(sum(l.quantity) filter (where i.created_at > now() - interval '90 days'), 0), min(i.created_at), max(i.created_at),
    (select b.supplier_name::text from public.purchases b where me.buys and b.organization_id = me.org and b.product_id = l.product_id and b.deleted_at is null order by b.created_at desc limit 1)
  from me join public.invoices i on i.organization_id = me.org and i.deleted_at is null and i.status is distinct from 'returned'
    join public.invoice_items l on l.invoice_id = i.id and l.product_id is not null
  group by l.product_id, me.org, me.buys
$$;
revoke all on function public.product_movement() from public, anon;
grant execute on function public.product_movement() to authenticated;

-- Names for "sales per employee". The staff list itself stays with whoever manages users.
create function public.seller_names() returns table(id uuid, name text) language sql stable security definer set search_path = '' as $$
  select u.id, coalesce(nullif(trim(u.full_name), ''), split_part(u.email, '@', 1))::text from public.user_profiles u
  where u.organization_id = public.get_my_org_id() and public.is_my_account_active() and public.has_staff_permission('view_reports')
$$;
revoke all on function public.seller_names() from public, anon;
grant execute on function public.seller_names() to authenticated;

-- 6. Drawer, currency change and store removal know the new data --------------------------------------
select pg_temp.patch('public.drawer_totals(uuid)', 'select v.type, v.amount from', 'select v.type, v.amount, v.category from');
select pg_temp.patch('public.drawer_totals(uuid)', 'from sold where drawer), 0),', 'from sold where drawer), 0)
      + coalesce((select sum(amount) from cash_vouchers where type = ''receipt'' and category = ''دفعة فاتورة''), 0),');
select pg_temp.patch('public.drawer_totals(uuid)', 'cash_vouchers where type = ''receipt''), 0),', 'cash_vouchers where type = ''receipt'' and category is distinct from ''دفعة فاتورة''), 0),');
select pg_temp.patch('public.drawer_totals(uuid)', '''creditSales'', coalesce((select sum(total_amount) from', '''creditSales'', coalesce((select sum(total_amount - coalesce((select sum(value::numeric) from jsonb_each_text(payments)), 0)) from');
select pg_temp.patch('public.drawer_totals(uuid)', '''تحويل'', ''بطاقة''))), 0),', '''تحويل'', ''بطاقة''))), 0)
      + coalesce((select sum(e.value::numeric) from sold, jsonb_each_text(sold.payments) e where e.key <> ''cash'' and sold.status is distinct from ''returned''), 0),');
-- The cash parts of a split invoice are vouchers, which the cash box list already shows one by one.
select pg_temp.patch('public.devo_cash_days()', 'payment_type in (''credit'',''آجل'') then total_amount else 0 end credit', 'payment_type in (''credit'',''آجل'') then total_amount-coalesce((select sum(value::numeric) from jsonb_each_text(payments)),0) else 0 end credit');
select pg_temp.patch('public.devo_cash_days()', '''تحويل'',''بطاقة'')) then total_amount else 0 end electronic', '''تحويل'',''بطاقة'')) then total_amount when status is distinct from ''returned'' then coalesce((select sum(value::numeric) from jsonb_each_text(payments) where key<>''cash''),0) else 0 end electronic');
select pg_temp.patch('public.convert_store_currency(text,numeric,numeric)', 'return_refund = round(return_refund * p_factor, d), currency', 'return_refund = round(return_refund * p_factor, d),
    payments = CASE WHEN payments IS NOT NULL THEN COALESCE((SELECT jsonb_object_agg(key, round(value::numeric * p_factor, d)) FROM jsonb_each_text(payments)), ''{}'') END,
    installments = (SELECT jsonb_agg(jsonb_build_object(''due'', e -> ''due'', ''amount'', round((e ->> ''amount'')::numeric * p_factor, d))) FROM jsonb_array_elements(installments) e), currency');
select pg_temp.patch('public.convert_store_currency(text,numeric,numeric)', '  UPDATE sales_invoices SET', '  UPDATE purchase_returns SET amount = round(amount * p_factor, d) WHERE organization_id = org;
  UPDATE sales_invoices SET');
select pg_temp.patch('public.admin_delete_store(uuid)', '''purchases'',''journal_entry_lines''', '''purchase_returns'',''purchases'',''journal_entry_lines''');

notify pgrst, 'reload schema';
