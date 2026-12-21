-- Apply once, after invoice corrections and payment methods. No historical backfill.
begin;
set local lock_timeout='3s';

create table public.drawer_shifts (
 id uuid primary key default gen_random_uuid(), organization_id uuid not null,
 actor uuid not null, employee text not null, drawer uuid not null references public.treasuries(id),
 drawer_name text not null, currency text not null, opened_at timestamptz not null default clock_timestamp(),
 opening numeric(19,4) not null, start_balance numeric(19,4) not null,
 closed_at timestamptz, closed_by uuid, expected numeric(19,4), counted numeric(19,4), note text
);
create unique index occupied_drawer on public.drawer_shifts(drawer) where closed_at is null;
create unique index active_cashier on public.drawer_shifts(organization_id,actor) where closed_at is null;
create index drawer_history on public.drawer_shifts(organization_id,opened_at desc);
alter table public.drawer_shifts enable row level security;
revoke all on public.drawer_shifts from public,anon,authenticated;
grant select(id,organization_id,actor,employee,drawer,drawer_name,currency,opened_at,opening,closed_at,closed_by,expected,counted,note) on public.drawer_shifts to authenticated;
create policy shift_visibility on public.drawer_shifts for select to authenticated using (
 organization_id=public.get_my_org_id() and public.is_my_account_active() and
 (public.has_staff_permission('manage_finance') or (actor=auth.uid() and public.has_staff_permission('pos_sell')))
);

create function public.drawer_handover(p_drawer uuid,p_amount numeric,p_shift uuid default null,p_note text default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare org uuid:=public.get_my_org_id(); who uuid:=auth.uid(); box public.treasuries; s public.drawer_shifts; due numeric;
begin
 if org is null or who is null or public.is_my_account_active() is not true or
 not coalesce(public.has_staff_permission('pos_sell') or public.has_staff_permission('manage_finance'),false)
 then raise exception 'تعذر التحقق من صلاحية الصندوق'; end if;
 if p_amount is null or p_amount not between 0 and 99999999999999 or round(p_amount,4)<>p_amount or length(p_note)>300 then raise exception 'راجع المبلغ والملاحظة'; end if;
 select * into box from public.treasuries where id=p_drawer and organization_id=org for update;
 if not found then raise exception 'الصندوق غير متاح'; end if;
 if p_shift is null then
   insert into public.drawer_shifts(organization_id,actor,employee,drawer,drawer_name,currency,opening,start_balance)
   values(org,who,coalesce((select full_name from public.user_profiles where id=who),'موظف'),box.id,box.name,box.currency,p_amount,coalesce(box.balance,0)) returning id into p_shift;
 else
   select * into s from public.drawer_shifts where id=p_shift and drawer=p_drawer and organization_id=org and closed_at is null for update;
   if not found or (s.actor<>who and public.has_staff_permission('manage_finance') is not true) then raise exception 'لا توجد وردية متاحة للتسليم'; end if;
   if s.currency is distinct from box.currency then raise exception 'تغيّرت عملة الصندوق'; end if;
   due:=s.opening+coalesce(box.balance,0)-s.start_balance;
   if p_amount<>due and nullif(trim(p_note),'') is null then raise exception 'يوجد فرق، اكتب سبب الفرق قبل التسليم'; end if;
   update public.drawer_shifts set expected=due,counted=p_amount,note=nullif(trim(p_note),''),closed_by=who,closed_at=clock_timestamp() where id=s.id;
 end if;
 return p_shift;
exception when unique_violation then raise exception 'لديك وردية مفتوحة أو الصندوق مستلم من موظف آخر';
end $$;
-- The ledger balance, not timestamps on invoices, captures refunds, vouchers and expenses.
create function public.shift_currency_guard() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.currency is distinct from old.currency and exists(select from public.drawer_shifts where drawer=old.id and closed_at is null)
 then raise exception 'سلّم الصندوق قبل تغيير عملته'; end if;
 return new;
end $$;
create trigger check_shift_currency before update of currency on public.treasuries for each row execute function public.shift_currency_guard();

create table public.stock_counts (
 id uuid primary key default gen_random_uuid(),organization_id uuid not null,actor uuid not null,
 warehouse_id uuid not null,product_id uuid not null,product_name text not null,warehouse_name text not null,
 before_qty numeric not null,counted numeric not null,damaged numeric not null,note text,created_at timestamptz not null default clock_timestamp()
);
create index count_history on public.stock_counts(organization_id,created_at desc);
alter table public.stock_counts enable row level security;
revoke all on public.stock_counts from public,anon,authenticated;
grant select on public.stock_counts to authenticated;
create policy count_visibility on public.stock_counts for select to authenticated using (
 organization_id=public.get_my_org_id() and public.is_my_account_active() and public.has_staff_permission('manage_inventory')
);

create function public.record_stock_count(p_id uuid,p_warehouse uuid,p_product uuid,p_before numeric,p_count numeric,p_damaged numeric,p_note text)
returns uuid language plpgsql security definer set search_path='' as $$
declare org uuid:=public.get_my_org_id(); pname text; wname text; qty numeric; prior public.stock_counts;
begin
 if org is null or auth.uid() is null or public.is_my_account_active() is not true or public.has_staff_permission('manage_inventory') is not true then raise exception 'لا تملك صلاحية الجرد'; end if;
 if p_count is null or p_damaged is null or p_count not between 0 and 999999999999 or p_damaged not between 0 and p_count or
 round(p_count,2)<>p_count or round(p_damaged,2)<>p_damaged or length(p_note)>300 then raise exception 'راجع الكميات والملاحظة'; end if;
 select name into wname from public.warehouses where id=p_warehouse and organization_id=org and deleted_at is null;
 select name into pname from public.products where id=p_product and organization_id=org and deleted_at is null for update;
 if wname is null or pname is null then raise exception 'راجع المخزن والمنتج'; end if;
 select * into prior from public.stock_counts where id=p_id;
 if found then
  if (prior.organization_id,prior.actor,prior.warehouse_id,prior.product_id,prior.before_qty,prior.counted,prior.damaged,prior.note)
    is distinct from (org,auth.uid(),p_warehouse,p_product,p_before,p_count,p_damaged,p_note) then raise exception 'راجع رقم الجرد'; end if;
  return p_id;
 end if;
 select quantity into qty from public.product_warehouse_stock where product_id=p_product and warehouse_id=p_warehouse and organization_id=org for update;
 if not found or qty is null or qty is distinct from p_before then raise exception 'تغيّر المخزون، حدّث الصفحة وأعد العد'; end if;
 if (qty<>p_count or p_damaged>0) and nullif(trim(p_note),'') is null then raise exception 'اكتب سبب الفرق أو التلف'; end if;
 insert into public.stock_counts(id,organization_id,actor,warehouse_id,product_id,product_name,warehouse_name,before_qty,counted,damaged,note)
 values(p_id,org,auth.uid(),p_warehouse,p_product,pname,wname,qty,p_count,p_damaged,p_note);
 if qty<>p_count-p_damaged then
  update public.product_warehouse_stock set quantity=p_count-p_damaged where organization_id=org and product_id=p_product and warehouse_id=p_warehouse;
  update public.products set quantity=(select sum(quantity) from public.product_warehouse_stock where organization_id=org and product_id=p_product) where id=p_product and organization_id=org;
 end if;
 return p_id;
end $$;

create table public.sale_limits(
 organization_id uuid not null,kind text not null check(kind in ('credit','discount')),subject uuid not null,
 cap numeric(19,4) not null check(cap>=0 and (kind<>'discount' or cap<=100)),
 changed_by uuid not null,changed_at timestamptz not null default now(),primary key(organization_id,kind,subject)
);
create table public.sale_exceptions(
 id uuid primary key default gen_random_uuid(), organization_id uuid not null, actor uuid not null,
 employee text, number text not null, details jsonb not null, reason text not null,
 state text not null default 'pending' check(state in ('pending','approved','rejected','used')),
 created_at timestamptz not null default now(), decided_by uuid, decided_at timestamptz
);
create index exceptions_inbox on public.sale_exceptions(organization_id,state,created_at desc);
create index exceptions_lookup on public.sale_exceptions(organization_id,actor,number,created_at desc);
alter table public.sale_limits enable row level security;
alter table public.sale_exceptions enable row level security;
revoke all on public.sale_limits,public.sale_exceptions from public,anon,authenticated;
grant select on public.sale_limits,public.sale_exceptions to authenticated;
-- Limits are amounts in the base currency. Do not silently reinterpret them.
create function public.guard_limit_currency() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.currency is distinct from old.currency and exists(select from public.sale_limits where organization_id=old.id and kind='credit')
 then raise exception 'ألغِ سقوف الديون قبل تحويل العملة ثم أعد تحديدها بالعملة الجديدة'; end if;
 return new;
end $$;
revoke all on function public.guard_limit_currency() from public,anon,authenticated;
create trigger check_limit_currency before update of currency on public.organizations for each row execute function public.guard_limit_currency();
create function public.controls_owner() returns boolean language sql stable security definer set search_path='' as $$
 select public.is_my_account_active() and exists(select from public.organizations where id=public.get_my_org_id() and owner_id=auth.uid())
$$;
create function public.controls_reviewer() returns boolean language sql stable security definer set search_path='' as $$
 select public.controls_owner() or (public.is_my_account_active() and public.is_manager_or_above() and public.has_staff_permission('approve_invoice_edits') and public.has_staff_permission('view_sales'))
$$;
create policy limit_owner on public.sale_limits for select to authenticated using (organization_id=public.get_my_org_id() and public.controls_owner());
create policy exception_access on public.sale_exceptions for select to authenticated using (
 organization_id=public.get_my_org_id() and public.is_my_account_active() and (actor=auth.uid() or public.controls_reviewer())
);
create function public.set_sale_limit(p_kind text,p_subject uuid,p_cap numeric)
returns void language plpgsql security definer set search_path='' as $$
declare org uuid:=public.get_my_org_id();
begin
 if public.controls_owner() is not true then raise exception 'تحديد السقف لصاحب المتجر فقط'; end if;
 if p_kind='credit' then
  perform 1 from public.organizations where id=org for share;
  perform 1 from public.customers where id=p_subject and organization_id=org and deleted_at is null for update;
 elsif p_kind='discount' then
  perform 1 from public.user_profiles where id=p_subject and organization_id=org and id<>auth.uid() for update;
 else raise exception 'نوع غير صالح'; end if;
 if not found then raise exception 'تعذر العثور على الحساب'; end if;
 if p_cap is null then
  delete from public.sale_limits where organization_id=org and kind=p_kind and subject=p_subject;
 else
  if p_cap not between 0 and (case when p_kind='credit' then 99999999999999 else 100 end) or round(p_cap,4)<>p_cap then raise exception 'راجع قيمة السقف'; end if;
  insert into public.sale_limits(organization_id,kind,subject,cap,changed_by) values(org,p_kind,p_subject,p_cap,auth.uid())
   on conflict(organization_id,kind,subject) do update set cap=excluded.cap,changed_at=clock_timestamp(),changed_by=auth.uid();
 end if;
end $$;

create function public.decide_sale_exception(p_id uuid,p_approve boolean)
returns void language plpgsql security definer set search_path='' as $$
begin
 if public.controls_reviewer() is not true or p_approve is null then raise exception 'لا تملك صلاحية الموافقة'; end if;
 update public.sale_exceptions set state=case when p_approve then 'approved' else 'rejected' end,decided_at=clock_timestamp(),decided_by=auth.uid()
 where organization_id=public.get_my_org_id() and id=p_id and (actor<>auth.uid() or public.controls_owner()) and state='pending' and created_at>now()-interval '30 minutes';
 if not found then raise exception 'الطلب منتهي أو تمت مراجعته أو يخصك'; end if;
end $$;

-- Same check before queuing and inside the sale transaction. Lock the customer
-- before summing unpaid invoices so two cashiers cannot spend the same headroom.
create function public.check_sale_limits(p_payload jsonb,p_request boolean)
returns text language plpgsql security definer set search_path='' as $$
<<limits>>
declare
 org uuid:=public.get_my_org_id(); who uuid:=auth.uid(); cust uuid:=nullif(p_payload->>'customer_id','')::uuid;
 num text:=p_payload->>'invoice_number'; pct numeric; ceiling numeric; owed numeric:=0; debt numeric:=0;
 disc numeric:=coalesce((p_payload->>'discount_amount')::numeric,0); gross numeric:=0; markdown numeric:=0;
 shipping numeric:=coalesce((p_payload->>'shipping_amount')::numeric,0); paid numeric:=coalesce((p_payload->>'received_amount')::numeric,0);
 qty numeric; price numeric; base numeric; item jsonb; reason text:=''; snapshot jsonb; req public.sale_exceptions;
 credit boolean:=coalesce(p_payload->>'payment_type','cash') in ('credit','آجل','دين');
begin
 if who is null or org is null or public.is_my_account_active() is not true or public.has_staff_permission('pos_sell') is not true
 or (p_payload->>'organization_id' is not null and (p_payload->>'organization_id')::uuid<>org) then raise exception 'تعذر التحقق من صلاحية البيع'; end if;
 if coalesce(p_payload->>'payment_type','cash') not in ('cash','نقدي','credit','آجل','دين') then raise exception 'راجع نوع الدفع'; end if;
 -- Existing clients allow a new customer by name/phone. Require an ID only
 -- when this store has enabled credit ceilings to avoid skipping a limit.
 if credit and cust is null and exists(select from public.sale_limits where organization_id=org and kind='credit')
 then raise exception 'اختر زبوناً مسجلاً للبيع الآجل'; end if;
 if credit and cust is not null then
  perform 1 from public.customers where id=cust and organization_id=org and deleted_at is null for update;
  if not found then raise exception 'راجع الزبون'; end if;
  select cap into ceiling from public.sale_limits where organization_id=org and kind='credit' and subject=cust;
 end if;
 select cap into pct from public.sale_limits where organization_id=org and kind='discount' and subject=who;
 if pct is null and ceiling is null then return null; end if;
 if num is null or length(num) not between 1 and 100 or jsonb_array_length(p_payload->'items') not between 1 and 1000 or pg_column_size(p_payload)>262144 then raise exception 'راجع بيانات الفاتورة'; end if;
 for item in select value from jsonb_array_elements(p_payload->'items') order by value->>'product_id' loop
  price:=(item->>'price')::numeric; qty:=(item->>'quantity')::numeric;
  select least(coalesce(sell_price,0),coalesce(nullif(wholesale_price,0),sell_price,0)) into base from public.products
    where id=(item->>'product_id')::uuid and organization_id=org and deleted_at is null for update;
  if not found or price is null or qty is null or price<0 or qty<=0 then raise exception 'راجع المنتج أو الكمية'; end if;
  gross:=gross+qty*price; markdown:=markdown+qty*greatest(0,base-price);
 end loop;
 if disc not between 0 and gross or shipping<0 or paid<0 then raise exception 'راجع مبالغ الفاتورة'; end if;
 if pct is not null and (disc+markdown)*100>(gross+markdown)*pct then
  reason:=format('الخصم %s يتجاوز سقف %s%%',trim_scale(disc+markdown),trim_scale(pct));
 end if;
 if ceiling is not null then
  debt:=greatest(0,gross-disc+shipping-paid);
  select coalesce(sum(greatest(0,coalesce(remaining_debt,case when payment_type in ('credit','آجل','دين') then total_amount else 0 end))),0)
    into owed from public.invoices where organization_id=org and customer_id=cust and deleted_at is null and status is distinct from 'returned';
  if debt>0 and owed+debt>ceiling then
   reason:=concat_ws(' · ',nullif(reason,''),format('الدين بعد البيع %s يتجاوز السقف %s',trim_scale(owed+debt),trim_scale(ceiling)));
  end if;
 end if;
 if reason='' then return null; end if;
 snapshot:=jsonb_build_object('sale',jsonb_build_object('customer_name',coalesce((select name from public.customers where organization_id=org and id=cust),'عميل نقدي')),
  'fingerprint',encode(sha256(convert_to((p_payload-'created_at')::text,'UTF8')),'hex'),'owed',owed,'amount',gross-disc+shipping,'markdown',markdown,'day',((p_payload->>'created_at')::timestamptz at time zone 'Asia/Baghdad')::date);
 perform pg_advisory_xact_lock(hashtextextended(who::text,1));
 select * into req from public.sale_exceptions where organization_id=org and actor=who and number=num
   and created_at>now()-interval '30 minutes' and details=snapshot and sale_exceptions.reason=limits.reason
   order by created_at desc limit 1 for update;
 if found then
  if req.state='approved' then
   if not p_request then update public.sale_exceptions set state='used' where id=req.id; end if;
   return null;
  elsif req.state='rejected' then return reason||' · رُفض الطلب، عدّل الفاتورة';
  elsif req.state='used' then return 'استُخدمت الموافقة مسبقاً، راجع سجل المبيعات';
  end if;
  return reason||' · بانتظار الموافقة، أعد إتمام البيع بعد الموافقة';
 end if;
 if not p_request then return reason||' · اطلب موافقة قبل البيع'; end if;
 if disc+markdown>0 and public.has_staff_permission('apply_discounts') is not true then raise exception 'لا تملك صلاحية الخصم'; end if;
 if (select count(*) from public.sale_exceptions where organization_id=org and actor=who and created_at>now()-interval '30 minutes')>=20
 then raise exception 'طلبات كثيرة، راجع المسؤول'; end if;
 -- A changed basket supersedes earlier requests for the same invoice.
 update public.sale_exceptions set state='rejected',decided_at=clock_timestamp() where organization_id=org and actor=who and number=num and state in ('pending','approved');
 insert into public.sale_exceptions(organization_id,actor,employee,number,details,reason)
 values(org,who,(select full_name from public.user_profiles where id=who),num,snapshot,reason);
 return reason||' · أُرسل طلب موافقة، أعد إتمام البيع خلال 30 دقيقة بعد الموافقة';
end $$;

create function public.request_sale_exception(p_payload jsonb) returns text language sql security definer set search_path='' as $$
 select public.check_sale_limits(p_payload,true)
$$;
alter function public.create_sale_atomic(jsonb) rename to sale_before_limits;
revoke all on function public.sale_before_limits(jsonb) from public,anon,authenticated;
create function public.create_sale_atomic(p_payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare warning text;
begin
 warning:=public.check_sale_limits(p_payload,false);
 if warning is not null then raise exception '%',warning; end if;
 return public.sale_before_limits(p_payload);
end $$;
revoke all on function public.check_sale_limits(jsonb,boolean),public.shift_currency_guard() from public,anon,authenticated;
revoke all on function public.drawer_handover(uuid,numeric,uuid,text),public.record_stock_count(uuid,uuid,uuid,numeric,numeric,numeric,text),
 public.controls_owner(),public.controls_reviewer(),public.set_sale_limit(text,uuid,numeric),public.decide_sale_exception(uuid,boolean),
 public.request_sale_exception(jsonb),public.create_sale_atomic(jsonb) from public,anon,authenticated;
grant execute on function public.drawer_handover(uuid,numeric,uuid,text),public.record_stock_count(uuid,uuid,uuid,numeric,numeric,numeric,text),
 public.controls_owner(),public.controls_reviewer(),public.set_sale_limit(text,uuid,numeric),public.decide_sale_exception(uuid,boolean),
 public.request_sale_exception(jsonb),public.create_sale_atomic(jsonb) to authenticated;
notify pgrst,'reload schema';
commit;
