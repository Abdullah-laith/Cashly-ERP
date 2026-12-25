-- Final review hardening. The browser keeps only the table writes the site and the Windows app really use;
-- money, staff and store rows change through the server routes and the SECURITY DEFINER functions.
-- Safe to run twice. No row is changed or removed.

-- 1. Staff rows: a user manager could call the API directly and appoint managers, disable the manager,
--    or clear a role (a NULL role was read as "store owner"). Staff changes go through /api/staff only.
alter table public.user_profiles alter column role set not null;
revoke insert, update, delete, truncate on public.user_profiles from authenticated, anon;
grant update (full_name) on public.user_profiles to authenticated;

CREATE OR REPLACE FUNCTION public.has_staff_permission(permission_name text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT COALESCE(
    (SELECT COALESCE(is_super_admin, FALSE)
            OR (COALESCE(is_active, FALSE) AND (COALESCE(role, '') IN ('owner','admin')
                OR (COALESCE(permissions ->> permission_name, '') = 'true'
                  AND (permission_name NOT IN ('view_dashboard_profits','manage_purchases','view_cost_prices')
                    OR permissions::jsonb @> '{"view_cost_prices":true}'::jsonb))))
     FROM public.user_profiles WHERE id = auth.uid()),
    EXISTS (SELECT 1 FROM public.organizations WHERE owner_id = auth.uid())
  )
$function$;

CREATE OR REPLACE FUNCTION public.is_manager_or_above()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT COALESCE(
    (SELECT COALESCE(is_super_admin, FALSE) OR (COALESCE(is_active, FALSE) AND COALESCE(role, '') IN ('owner', 'admin', 'manager')) FROM public.user_profiles WHERE id = auth.uid()),
    EXISTS (SELECT 1 FROM public.organizations WHERE owner_id = auth.uid())
  )
$function$;

-- 2. Stores are created only by the signup trigger. An employee could add a store in their own name;
--    removing that store from the admin page then erased the employee and their sales in the real store.
drop policy if exists organizations_owner_insert on public.organizations;
revoke insert, update, delete, truncate on public.organizations from authenticated, anon;

-- The auth server can store app_metadata after the insert, so the staff route also marks user_metadata.
-- A visitor who sets this mark themselves only ends up without a store.

CREATE OR REPLACE FUNCTION public.provision_new_account()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE new_org UUID;
BEGIN
  IF 'true' IN (COALESCE(NEW.raw_app_meta_data ->> 'staff', ''), COALESCE(NEW.raw_user_meta_data ->> 'staff', '')) THEN RETURN NEW; END IF;
  INSERT INTO public.organizations (owner_id, name, subscription_status, trial_ends_at, plan_name)
  VALUES (NEW.id, COALESCE(NULLIF(NEW.raw_user_meta_data ->> 'business_name', ''), 'Cashly'), 'trial', NOW() + INTERVAL '7 days', 'الباقة التجريبية')
  ON CONFLICT DO NOTHING RETURNING id INTO new_org;
  SELECT id INTO new_org FROM public.organizations WHERE owner_id = NEW.id LIMIT 1;
  INSERT INTO public.user_profiles (id, email, full_name, organization_id, role, is_active, is_super_admin)
  VALUES (NEW.id, NEW.email, COALESCE(NEW.raw_user_meta_data ->> 'full_name', NEW.email), new_org, 'owner', TRUE, FALSE)
  ON CONFLICT (id) DO UPDATE SET email = COALESCE(public.user_profiles.email, EXCLUDED.email), organization_id = COALESCE(public.user_profiles.organization_id, EXCLUDED.organization_id);
  RETURN NEW;
END $function$;

-- 3. Cash boxes, vouchers, expenses and closings: no page edits them directly.
revoke insert, update, delete, truncate on public.treasuries from authenticated, anon;
revoke update, truncate on public.vouchers from authenticated, anon;
revoke insert, update, truncate on public.expenses from authenticated, anon;
revoke update, delete, truncate on public.cash_closings from authenticated, anon;

CREATE OR REPLACE FUNCTION public.stamp_cash_closing()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF auth.uid() IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NOT public.is_manager_or_above() THEN RAISE EXCEPTION 'only a manager can edit a saved closing' USING ERRCODE = '42501'; END IF;
    NEW.user_id := OLD.user_id; NEW.employee_name := OLD.employee_name; NEW.created_at := OLD.created_at;
  ELSE
    NEW.user_id := auth.uid();
    NEW.created_at := now();
    NEW.employee_name := COALESCE((SELECT NULLIF(full_name, '') FROM public.user_profiles WHERE id = auth.uid()),
      (SELECT email FROM auth.users WHERE id = auth.uid()), 'مستخدم');
    NEW.expected_balance := public.drawer_expected_cash(COALESCE(NEW.organization_id, public.get_my_org_id()));
  END IF;
  NEW.difference := COALESCE(NEW.actual_balance, 0) - COALESCE(NEW.expected_balance, 0);
  RETURN NEW;
END $function$;

-- 4. Invoices are added by create_sale_atomic only (edits and deletes already were).
drop policy if exists invoice_add_via_rpc on public.invoices;
create policy invoice_add_via_rpc on public.invoices as restrictive for insert to authenticated with check (false);

-- 5. Direct edits may not move a row out of the store, relabel stock, or delete/restore without the permission.
create or replace function public.guard_row_identity() returns trigger
language plpgsql set search_path to 'public' as $function$
declare
  n jsonb := to_jsonb(new);
  o jsonb := to_jsonb(old);
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if (n -> 'organization_id', n -> 'user_id') is distinct from (o -> 'organization_id', o -> 'user_id') then
    raise exception 'tenant fields cannot be changed' using errcode = '42501';
  end if;
  if tg_table_name = 'product_warehouse_stock'
     and (n -> 'product_id', n -> 'warehouse_id') is distinct from (o -> 'product_id', o -> 'warehouse_id') then
    raise exception 'stock rows cannot be moved to another product or warehouse' using errcode = '42501';
  end if;
  if n -> 'deleted_at' is distinct from o -> 'deleted_at' and not public.has_staff_permission('delete_records') then
    raise exception 'ليس لديك صلاحية الحذف أو الاسترجاع' using errcode = '42501';
  end if;
  return new;
end $function$;
revoke all on function public.guard_row_identity() from public, anon, authenticated;
do $$
declare t text;
begin
  foreach t in array array['customers', 'products', 'suppliers', 'warehouses', 'purchases', 'product_warehouse_stock'] loop
    execute format('drop trigger if exists zz_guard_identity on public.%I', t);
    execute format('create trigger zz_guard_identity before update on public.%I for each row execute function public.guard_row_identity()', t);
  end loop;
end $$;

-- Vouchers are dated and signed by the server. The page has never sent these two fields.
create or replace function public.stamp_voucher() returns trigger
language plpgsql set search_path to 'public' as $function$
begin
  if current_user in ('authenticated', 'anon') then new.created_at := now(); new.user_id := auth.uid(); end if;
  return new;
end $function$;
revoke all on function public.stamp_voucher() from public, anon, authenticated;
drop trigger if exists stamp_voucher on public.vouchers;
create trigger stamp_voucher before insert on public.vouchers for each row execute function public.stamp_voucher();

-- 6. Audit: keep the old and new price, and log a removed stock row.

CREATE OR REPLACE FUNCTION public.audit_row_change()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  n jsonb := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END;
  o jsonb := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END;
  r jsonb := COALESCE(n, o);
  row_key text := TG_TABLE_NAME || ':' || COALESCE(r ->> 'id', (r ->> 'product_id') || '/' || (r ->> 'warehouse_id')) || ',';
  seen text := COALESCE(current_setting('cashly.audited', true), '');
  act text; entity text := rtrim(TG_TABLE_NAME, 's'); info jsonb := '{}'::jsonb;
BEGIN
  -- One row per record per transaction: a sale's follow-up updates or a return's extra writes are not separate events.
  IF auth.uid() IS NULL THEN RETURN NULL; END IF;
  IF position(row_key IN seen) > 0 THEN
    -- create_sale_atomic stamps payment_method right after the insert; keep the sale's log row accurate.
    IF TG_TABLE_NAME = 'invoices' AND TG_OP = 'UPDATE' AND (n ->> 'payment_method') IS DISTINCT FROM (o ->> 'payment_method') THEN
      UPDATE public.audit_logs SET details = details || jsonb_build_object('payment', n ->> 'payment_method')
      WHERE entity_id = n ->> 'id' AND action = 'create_sale' AND created_at = now();
    END IF;
    RETURN NULL;
  END IF;
  -- These tables are also written by SECURITY DEFINER RPCs (current_user is then the owner); only direct edits are audited here.
  IF TG_TABLE_NAME IN ('products', 'customers', 'suppliers', 'product_warehouse_stock') AND current_user <> 'authenticated' THEN RETURN NULL; END IF;

  IF TG_OP = 'DELETE' THEN
    act := CASE TG_TABLE_NAME WHEN 'vouchers' THEN 'delete_voucher' WHEN 'expenses' THEN 'delete_voucher' WHEN 'product_warehouse_stock' THEN CASE WHEN COALESCE((o ->> 'quantity')::numeric, 0) <> 0 THEN 'update_stock' END ELSE 'permanent_delete' END;
    IF TG_TABLE_NAME = 'product_warehouse_stock' THEN
      entity := 'product';
      info := jsonb_build_object('product', (SELECT name FROM public.products WHERE id = (o ->> 'product_id')::uuid), 'from', (o ->> 'quantity')::numeric, 'to', 0);
    END IF;
  ELSIF TG_OP = 'UPDATE' AND o ? 'deleted_at' AND (o ->> 'deleted_at') IS NULL AND (n ->> 'deleted_at') IS NOT NULL THEN
    act := CASE TG_TABLE_NAME WHEN 'invoices' THEN 'delete_invoice' WHEN 'customers' THEN 'delete_customer' WHEN 'products' THEN 'delete_product' WHEN 'purchases' THEN 'delete_purchase' ELSE 'delete_record' END;
  ELSIF TG_OP = 'UPDATE' AND (o ->> 'deleted_at') IS NOT NULL AND (n ->> 'deleted_at') IS NULL THEN
    act := 'restore_deleted';
  ELSIF TG_TABLE_NAME = 'invoices' THEN
    IF TG_OP = 'INSERT' THEN act := 'create_sale';
    ELSIF COALESCE(n ->> 'status', '') = 'returned' AND COALESCE(o ->> 'status', '') <> 'returned' THEN
      act := 'return_invoice'; info := jsonb_build_object('reason', n ->> 'return_reason');
    ELSIF COALESCE(o ->> 'status', '') = 'returned' AND COALESCE(n ->> 'status', '') <> 'returned' THEN act := 'undo_return';
    ELSIF COALESCE((n ->> 'refunded_amount')::numeric, 0) > COALESCE((o ->> 'refunded_amount')::numeric, 0) THEN
      act := 'return_invoice'; info := jsonb_build_object('partial', true, 'refunded', n ->> 'refunded_amount');
    ELSIF COALESCE(n ->> 'payment_status', '') = 'cancelled' AND COALESCE(o ->> 'payment_status', '') <> 'cancelled' THEN
      act := 'cancel_debt'; info := jsonb_build_object('debt', o ->> 'remaining_debt', 'reason', n ->> 'debt_cancellation_reason');
    -- Debt payments only move remaining_debt / payment_status; their voucher row is the audited event.
    ELSIF (n - ARRAY['remaining_debt', 'payment_status', 'paid_amount', 'updated_at']) IS DISTINCT FROM (o - ARRAY['remaining_debt', 'payment_status', 'paid_amount', 'updated_at']) THEN
      act := 'edit_invoice'; info := jsonb_build_object('old_total', o ->> 'total_amount', 'old_payment', COALESCE(o ->> 'payment_method', o ->> 'payment_type'));
    END IF;
    info := info || jsonb_build_object('invoice_number', r ->> 'invoice_number', 'customer', r ->> 'customer_name', 'total', r ->> 'total_amount', 'payment', COALESCE(r ->> 'payment_method', r ->> 'payment_type'));
  ELSIF TG_TABLE_NAME = 'products' THEN
    IF TG_OP = 'INSERT' THEN act := 'create_product';
    ELSIF (n - ARRAY['quantity', 'updated_at']) IS DISTINCT FROM (o - ARRAY['quantity', 'updated_at']) THEN act := 'edit_product';
      IF (n ->> 'sell_price') IS DISTINCT FROM (o ->> 'sell_price') THEN info := jsonb_build_object('old_price', o ->> 'sell_price', 'new_price', n ->> 'sell_price'); END IF;
    END IF;
  ELSIF TG_TABLE_NAME = 'product_warehouse_stock' THEN
    IF COALESCE((n ->> 'quantity')::numeric, 0) IS DISTINCT FROM COALESCE((o ->> 'quantity')::numeric, 0) THEN
      act := 'update_stock'; entity := 'product';
      info := jsonb_build_object('product', (SELECT name FROM public.products WHERE id = (n ->> 'product_id')::uuid),
        'from', COALESCE((o ->> 'quantity')::numeric, 0), 'to', (n ->> 'quantity')::numeric);
    END IF;
  ELSIF TG_TABLE_NAME = 'vouchers' THEN
    IF TG_OP = 'INSERT' THEN
      act := CASE n ->> 'type' WHEN 'refund' THEN NULL WHEN 'supplier_payment' THEN 'supplier_payment'
        WHEN 'receipt' THEN CASE WHEN n ->> 'account_id' IS NOT NULL THEN 'debt_payment' ELSE 'create_voucher' END ELSE 'create_voucher' END;
    ELSIF (n ->> 'amount') IS DISTINCT FROM (o ->> 'amount') THEN
      act := 'edit_voucher'; info := jsonb_build_object('old_amount', o ->> 'amount');
    END IF;
    info := info || jsonb_build_object('type', r ->> 'type', 'amount', r ->> 'amount', 'payment_method', r ->> 'payment_method', 'category', r ->> 'category');
  ELSIF TG_TABLE_NAME = 'expenses' AND TG_OP = 'INSERT' THEN
    act := 'create_voucher'; info := jsonb_build_object('type', 'expense', 'amount', n ->> 'amount', 'title', n ->> 'title');
  ELSIF TG_TABLE_NAME = 'purchases' AND TG_OP = 'INSERT' THEN
    act := 'create_purchase';
  END IF;

  IF act IS NULL THEN RETURN NULL; END IF;
  IF TG_TABLE_NAME IN ('products', 'customers', 'suppliers') THEN info := info || jsonb_build_object('name', r ->> 'name'); END IF;
  IF TG_TABLE_NAME = 'purchases' THEN
    info := info || jsonb_build_object('supplier', r ->> 'supplier_name', 'product', r ->> 'product_name', 'quantity', r ->> 'quantity', 'total', r ->> 'total_cost');
  END IF;
  INSERT INTO public.audit_logs (action, entity_type, entity_id, details)
  VALUES (act, entity, COALESCE(r ->> 'id', r ->> 'product_id'), jsonb_strip_nulls(info));
  PERFORM set_config('cashly.audited', seen || row_key, true);
  RETURN NULL;
END $function$;

-- 7. A settings row may only point at its owner's store.
alter policy org_settings_insert on public.organization_settings
  with check (user_id = (select auth.uid()) and (organization_id is null or organization_id = (select public.get_my_org_id())));
alter policy org_settings_update on public.organization_settings
  with check ((user_id = (select auth.uid()) or organization_id = (select public.get_my_org_id()))
    and (organization_id is null or organization_id = (select public.get_my_org_id())));
-- The admin page copies the store status here; the old check refused 'lifetime' and 'suspended'.
do $$
declare c text;
begin
  for c in select conname from pg_constraint where conrelid = 'public.organization_settings'::regclass and contype = 'c'
    and pg_get_constraintdef(oid) like '%subscription_status%' loop
    execute format('alter table public.organization_settings drop constraint %I', c);
  end loop;
end $$;
alter table public.organization_settings add constraint organization_settings_status_check
  check (subscription_status is null or subscription_status in ('trial', 'active', 'expired', 'lifetime', 'suspended')) not valid;

-- 8. 'NaN' passes every "less than" test, so one sale priced NaN turned the store's cash balance into NaN.

CREATE OR REPLACE FUNCTION public.sale_before_limits(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  can_discount BOOLEAN := public.has_staff_permission('apply_discounts');
  org UUID := public.get_my_org_id();
  line JSONB; lines JSONB := '[]'::JSONB;
  qty NUMERIC; price NUMERIC; floor_price NUMERIC; product_name TEXT;
  subtotal NUMERIC := 0;
  discount NUMERIC := COALESCE((p_payload ->> 'discount_amount')::NUMERIC, 0);
  shipping NUMERIC := COALESCE((p_payload ->> 'shipping_amount')::NUMERIC, 0);
  total NUMERIC; received NUMERIC; result JSONB;
BEGIN
  IF NOT public.has_staff_permission('pos_sell') THEN
    RAISE EXCEPTION 'ليس لديك صلاحية لهذه العملية' USING ERRCODE = '42501';
  END IF;
  FOR line IN SELECT value FROM jsonb_array_elements(COALESCE(p_payload -> 'items', '[]'::JSONB)) LOOP
    qty := (line ->> 'quantity')::NUMERIC;
    price := COALESCE((line ->> 'price')::NUMERIC, 0);
    IF qty IS NULL OR NOT (qty > 0 AND qty < 1e9 AND price >= 0 AND price < 1e12) OR qty <> trunc(qty) THEN RAISE EXCEPTION 'بيانات المنتج أو الكمية غير صحيحة'; END IF;
    SELECT p.name, LEAST(COALESCE(p.sell_price, 0), COALESCE(NULLIF(p.wholesale_price, 0), p.sell_price, 0))
      INTO product_name, floor_price
    FROM public.products p
    WHERE p.id = (line ->> 'product_id')::UUID
      AND (p.organization_id = org OR (p.organization_id IS NULL AND p.user_id = auth.uid()));
    -- unknown product: leave it to the sale body, which raises its own tenancy error
    IF FOUND AND NOT can_discount AND price < floor_price - 0.005 THEN
      RAISE EXCEPTION 'لا يمكنك البيع بأقل من سعر المنتج: % (ليس لديك صلاحية الخصم)', product_name USING ERRCODE = '42501';
    END IF;
    subtotal := subtotal + price * qty;
    lines := lines || jsonb_build_object('product_id', line ->> 'product_id', 'quantity', qty, 'price', price);
  END LOOP;
  IF NOT (shipping >= 0 AND shipping < 1e12) THEN RAISE EXCEPTION 'أجور التوصيل غير صحيحة'; END IF;
  IF discount < 0 OR discount > subtotal + 0.005 THEN RAISE EXCEPTION 'قيمة الخصم غير صحيحة'; END IF;
  IF discount > 0 AND NOT can_discount THEN
    RAISE EXCEPTION 'ليس لديك صلاحية تطبيق الخصم' USING ERRCODE = '42501';
  END IF;
  total := GREATEST(subtotal - discount + shipping, 0);
  received := COALESCE((p_payload ->> 'received_amount')::NUMERIC, 0);
  IF COALESCE(p_payload ->> 'payment_type', 'cash') IN ('cash', 'نقدي') THEN
    received := total;  -- POS always sends received = total for cash
  ELSE
    IF NOT (received >= 0 AND received < 1e12) THEN RAISE EXCEPTION 'المبلغ المقبوض غير صحيح'; END IF;
    received := LEAST(received, total);
  END IF;
  result := public.create_sale_atomic__impl(p_payload || jsonb_build_object(
    'items', lines, 'subtotal_amount', subtotal, 'discount_amount', discount,
    'shipping_amount', shipping, 'total_amount', total, 'received_amount', received));
  IF p_payload ->> 'payment_method' IN ('cash', 'qi_card', 'zain_cash', 'balance', 'asia_pay', 'fib') THEN
    UPDATE public.invoices SET payment_method = p_payload ->> 'payment_method' WHERE id = (result ->> 'id')::UUID;
    result := result || jsonb_build_object('payment_method', p_payload ->> 'payment_method');
  END IF;
  RETURN result;
END $function$;

do $$
declare r record;
begin
  for r in
    select c.table_name t, string_agg(format('%I is distinct from ''NaN''', c.column_name), ' and ' order by c.ordinal_position) rule
    from information_schema.columns c
    join information_schema.tables b on b.table_schema = c.table_schema and b.table_name = c.table_name and b.table_type = 'BASE TABLE'
    where c.table_schema = 'public' and c.data_type = 'numeric'
      and c.table_name in ('invoices', 'invoice_items', 'products', 'product_warehouse_stock', 'treasuries', 'customers', 'suppliers', 'vouchers', 'expenses', 'purchases', 'cash_closings', 'organization_settings')
    group by 1
  loop
    execute format('alter table public.%I drop constraint if exists %I', r.t, r.t || '_real_numbers');
    execute format('alter table public.%I add constraint %I check (%s)', r.t, r.t || '_real_numbers', r.rule);
  end loop;
end $$;

-- 9. Nothing in the app needs these from the browser, and a new function should not be public by default.
revoke truncate, trigger, references on all tables in schema public from authenticated, anon;
revoke insert, update, delete on all tables in schema public from anon;
do $$
declare f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_proc p where p.pronamespace = 'public'::regnamespace and has_function_privilege('anon', p.oid, 'execute') loop
    if has_function_privilege('authenticated', f, 'execute') then execute format('grant execute on function %s to authenticated', f); end if;
    execute format('grant execute on function %s to service_role', f);
    execute format('revoke execute on function %s from public, anon', f);
  end loop;
end $$;
drop policy if exists "product images org read" on storage.objects;
create policy "product images org read" on storage.objects for select to authenticated
  using (bucket_id = 'product-images' and (storage.foldername(name))[1] = (select public.get_my_org_id())::text and (select public.is_my_account_active()));
alter default privileges in schema public revoke truncate, trigger, references on tables from authenticated, anon;
alter default privileges in schema public revoke insert, update, delete on tables from anon;
alter default privileges in schema public revoke execute on functions from anon;

-- 10. Private notes of the system owner about a store were readable by that store (it selects its whole row).
--     The admin route now keeps them here; the old column is emptied after that version is live.
create table if not exists public.organization_notes (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  notes text not null default '',
  updated_at timestamptz not null default now());
alter table public.organization_notes enable row level security;
revoke all on public.organization_notes from public, anon, authenticated;
grant all on public.organization_notes to service_role;
insert into public.organization_notes (organization_id, notes)
  select id, admin_notes from public.organizations where coalesce(admin_notes, '') <> '' on conflict do nothing;
