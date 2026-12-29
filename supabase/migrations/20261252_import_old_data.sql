-- Old books: products without a barcode, customers with old debts, suppliers with old balances.
-- Safe to repeat: what is already in the store is skipped, so a retry never doubles stock or debt.
begin;
set local lock_timeout='3s';

create or replace function public.import_catalog(p_store uuid,p_warehouse uuid,p_rows jsonb)
returns integer language plpgsql security definer set search_path='' as $$
declare org uuid:=public.get_my_org_id(); r record; pid uuid; n integer:=0;
begin
 if public.controls_owner() is not true or p_store is distinct from org or org is null then raise exception 'الاستيراد لصاحب المتجر فقط'; end if;
 if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 2000 or pg_column_size(p_rows)>2000000 then raise exception 'ملف غير صالح'; end if;
 perform pg_advisory_xact_lock(hashtextextended(org::text,47));
 perform 1 from public.warehouses where id=p_warehouse and organization_id=org and deleted_at is null for share;
 if not found then raise exception 'المخزن غير متاح'; end if;
 -- The barcode names a product; without one, its name does.
 if exists(select from jsonb_array_elements(p_rows) j group by coalesce('b:'||lower(nullif(trim(j->>'sku'),'')),'n:'||public.normalize_customer_name(j->>'name')) having count(*)>1)
 then raise exception 'منتج مكرر في الملف'; end if;
 for r in select x.*,nullif(trim(x.sku),'') as bar from jsonb_to_recordset(p_rows) as x(name text,sku text,cost numeric,price numeric,qty integer,carton integer,dozen boolean,expiry date)
  where case when nullif(trim(x.sku),'') is null
   then public.normalize_customer_name(x.name) not in(select public.normalize_customer_name(p.name) from public.products p where p.organization_id=org and p.deleted_at is null)
   else lower(trim(x.sku)) not in(select lower(k) from public.products p cross join lateral unnest(array[p.sku::text,p.code::text]) k where p.organization_id=org and p.deleted_at is null and k is not null) end
 loop
  if coalesce(length(trim(r.name)),0) not between 1 and 150 or length(r.bar)>64
   or r.price is null or r.price not between 0 and 999999999999 or r.cost is null or r.cost not between 0 and 999999999999
   or r.qty is null or r.qty not between 0 and 1000000 then raise exception 'راجع أسماء المنتجات والكميات والأسعار'; end if;
  insert into public.products(organization_id,user_id,name,sku,code,unit,cost_price,sell_price,quantity,carton_size,dozen_enabled,expiry_date)
   values(org,auth.uid(),trim(r.name),r.bar,coalesce(r.bar,'AUTO-'||gen_random_uuid()),'قطعة',r.cost,r.price,r.qty,r.carton,coalesce(r.dozen,false),r.expiry) returning id into pid;
  insert into public.product_warehouse_stock(organization_id,user_id,product_id,warehouse_id,quantity,avg_cost)
   values(org,auth.uid(),pid,p_warehouse,r.qty,r.cost) on conflict(product_id,warehouse_id) do update set quantity=excluded.quantity,avg_cost=excluded.avg_cost;
  perform public.sync_product_total(pid);
  n:=n+1;
 end loop;
 if n>0 then insert into public.audit_logs(organization_id,user_id,user_name,action,entity_type,details) values(org,auth.uid(),'','import_data','products',jsonb_build_object('quantity',n)); end if;
 return n;
end $$;

-- An old debt is an invoice row numbered OLD-..., with the debt in remaining_debt and a zero total:
-- it can be collected, aged and cancelled like any debt, but it never counts as a sale or a profit.
create function public.import_contacts(p_store uuid,p_kind text,p_rows jsonb)
returns integer language plpgsql security definer set search_path='' as $$
declare org uuid:=public.get_my_org_id(); r record; cid uuid; iid uuid; wh uuid; n integer:=0; owed numeric:=0; changed boolean;
 by_phone jsonb; by_name jsonb; by_bare_name jsonb; opened jsonb; at timestamptz;
begin
 if public.controls_owner() is not true or p_store is distinct from org or org is null then raise exception 'الاستيراد لصاحب المتجر فقط'; end if;
 if p_kind is null or p_kind not in('customers','suppliers') or jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 2000 or pg_column_size(p_rows)>2000000 then raise exception 'ملف غير صالح'; end if;
 -- Same lock as find_or_create_customer.
 perform pg_advisory_xact_lock(hashtext('customer:'||org::text));
 with c as materialized (
  select id,created_at,public.normalize_customer_phone(phone) ph,public.normalize_customer_name(name) nm from public.customers where p_kind='customers' and organization_id=org and deleted_at is null
  union all select id,created_at,public.normalize_customer_phone(phone),public.normalize_customer_name(name) from public.suppliers where p_kind='suppliers' and organization_id=org and deleted_at is null)
 select coalesce(jsonb_object_agg(ph,id order by created_at desc) filter(where ph<>''),'{}'),
  coalesce(jsonb_object_agg(nm,id order by created_at desc) filter(where nm<>''),'{}'),
  coalesce(jsonb_object_agg(nm,id order by created_at desc) filter(where nm<>'' and ph=''),'{}')
 into by_phone,by_name,by_bare_name from c;
 select coalesce(jsonb_object_agg(customer_id,1),'{}') into opened from public.invoices
  where p_kind='customers' and organization_id=org and invoice_number like 'OLD-%' and customer_id is not null and deleted_at is null
   and status is distinct from 'returned' and payment_status is distinct from 'cancelled';
 select id into wh from public.warehouses where organization_id=org and deleted_at is null order by is_default desc,created_at limit 1;

 for r in select trim(x.name) as name,public.normalize_customer_name(x.name) nm,public.normalize_customer_phone(x.phone) ph,nullif(trim(x.address),'') address,coalesce(x.amount,0) amount,x.date
  from jsonb_to_recordset(p_rows) as x(name text,phone text,address text,amount numeric,date date) loop
  if coalesce(length(r.name),0) not between 1 and 150 or r.nm='' or length(r.ph)>20 or length(r.address)>300 or r.amount not between 0 and 999999999999
   or r.date not between date '1990-01-01' and current_date+1 then raise exception 'راجع الأسماء والمبالغ والتواريخ'; end if;
  at:=least(coalesce((r.date+time '12:00') at time zone 'Asia/Baghdad',now()),now());
  changed:=false;
  cid:=coalesce(by_phone->>r.ph,case when r.ph='' then by_name->>r.nm else by_bare_name->>r.nm end)::uuid;
  if cid is null and p_kind='suppliers' then
   insert into public.suppliers(organization_id,user_id,name,phone,address,balance) values(org,auth.uid(),r.name,nullif(r.ph,''),r.address,r.amount);
   changed:=true;
  elsif p_kind='customers' then
   if cid is null then
    insert into public.customers(organization_id,user_id,name,phone,address,balance,last_invoice_date) values(org,auth.uid(),r.name,nullif(r.ph,''),r.address,0,at) returning id into cid;
    changed:=true;
   end if;
   if r.amount>0 and not opened ? cid::text then
    iid:=gen_random_uuid();
    -- One summary row in the log below, not a "sale" per debt.
    perform set_config('cashly.audited',coalesce(current_setting('cashly.audited',true),'')||'invoices:'||iid||',',true);
    insert into public.invoices(id,organization_id,user_id,invoice_number,customer_id,customer_name,customer_phone,total_amount,remaining_debt,payment_type,warehouse_id,created_at,notes)
     values(iid,org,auth.uid(),'OLD-'||upper(left(replace(iid::text,'-',''),10)),cid,r.name,nullif(r.ph,''),0,r.amount,'credit',wh,at,'دين سابق من دفتر قديم');
    update public.customers set balance=coalesce(balance,0)+r.amount where id=cid;
    opened:=opened||jsonb_build_object(cid,1);
    changed:=true;
   end if;
  end if;
  if changed then n:=n+1; owed:=owed+r.amount; end if;
 end loop;
 if n>0 then insert into public.audit_logs(organization_id,user_id,user_name,action,entity_type,details) values(org,auth.uid(),'','import_data',p_kind,jsonb_build_object('quantity',n,'total',owed)); end if;
 return n;
end $$;
revoke all on function public.import_contacts(uuid,text,jsonb) from public,anon;
grant execute on function public.import_contacts(uuid,text,jsonb) to authenticated;

-- Editing works from the total, which an old debt does not have.
create or replace function public.edit_debt_invoice_atomic(p_invoice_id uuid, p_payload jsonb)
 returns jsonb language plpgsql security definer set search_path to 'public' as $$
BEGIN
  IF NOT (public.has_staff_permission('manage_finance')) THEN RAISE EXCEPTION 'ليس لديك صلاحية لهذه العملية' USING ERRCODE = '42501'; END IF;
  IF EXISTS (SELECT 1 FROM public.invoices WHERE id = $1 AND organization_id = public.get_my_org_id() AND invoice_number LIKE 'OLD-%') THEN RAISE EXCEPTION 'الدين السابق ما يتعدل، سجّل دفعة أو ألغِ الدين'; END IF;
  RETURN public.edit_debt_invoice_atomic__impl($1, $2);
END $$;

-- Only change: a payment on an old debt (total 0) can be undone too.
create or replace function public.undo_linked_voucher()
 returns trigger language plpgsql security definer set search_path to 'public' as $$
declare
  part record;
  inv public.invoices;
begin
  if auth.uid() is null then return old; end if;
  if old.applied = '{}'::jsonb or (old.type = 'refund' and old.category in ('مرتجع', 'مرتجع جزئي')) then
    raise exception 'هذا السند ناتج عن إرجاع فاتورة ولا يُحذف وحده';
  end if;
  if old.applied is null then
    if old.type = 'receipt' and old.description like 'تحصيل دفعة من العميل%' then
      raise exception 'سند تحصيل قديم مرتبط بدين، لا يمكن حذفه';
    end if;
    return old;
  end if;
  for part in select key::uuid id, value::numeric amount from jsonb_each_text(old.applied) loop
    select * into inv from public.invoices where id = part.id and organization_id = old.organization_id for update;
    continue when not found;
    if inv.deleted_at is not null or inv.status = 'returned' or inv.payment_status = 'cancelled'
       or inv.payment_type not in ('credit', 'آجل', 'دين')
       or (coalesce(inv.invoice_number, '') not like 'OLD-%' and coalesce(inv.total_amount, 0) - coalesce(inv.remaining_debt, 0) < part.amount) then
      raise exception 'تغيّرت الفاتورة % بعد هذا السند، لا يمكن حذفه', coalesce(inv.invoice_number, '');
    end if;
    update public.invoices set remaining_debt = coalesce(remaining_debt, 0) + part.amount,
      paid_amount = greatest(coalesce(total_amount, 0) - coalesce(remaining_debt, 0) - part.amount, 0),
      payment_status = case when coalesce(total_amount, 0) - coalesce(remaining_debt, 0) - part.amount > 0 then 'partial' end
    where id = inv.id;
    update public.customers set balance = coalesce(balance, 0) + part.amount where id = inv.customer_id;
  end loop;
  return old;
end $$;
commit;
