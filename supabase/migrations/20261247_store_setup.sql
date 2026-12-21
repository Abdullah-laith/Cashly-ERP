-- Local staging; requires 20261245_store_controls.
begin;
set local lock_timeout='3s';
alter table public.products add column carton_size integer check(carton_size between 2 and 100000),
 add column dozen_enabled boolean not null default false, add column expiry_date date;
grant select(carton_size,dozen_enabled,expiry_date) on public.products to authenticated;
-- Retain the existing masked cost expressions and every column position.
do $$
declare definition text;
begin
 definition:=rtrim(pg_get_viewdef('public.products_costed'::regclass), E' ;\n');
 execute format('create or replace view public.products_costed with (security_invoker=true, security_barrier=true) as select v.*,p.carton_size,p.dozen_enabled,p.expiry_date from (%s) v join public.products p on p.id=v.id',definition);
end $$;

create function public.import_catalog(p_store uuid,p_warehouse uuid,p_rows jsonb)
returns integer language plpgsql security definer set search_path='' as $$
declare org uuid:=public.get_my_org_id(); r record; pid uuid; n integer:=0;
begin
 if public.controls_owner() is not true or p_store is distinct from org or org is null then raise exception 'الاستيراد لصاحب المتجر فقط'; end if;
 if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 2000 or pg_column_size(p_rows)>2000000 then raise exception 'ملف غير صالح'; end if;
 perform pg_advisory_xact_lock(hashtextextended(org::text,47));
 perform 1 from public.warehouses where id=p_warehouse and organization_id=org and deleted_at is null for share;
 if not found then raise exception 'المخزن غير متاح'; end if;
 if exists(select from jsonb_array_elements(p_rows) j group by lower(trim(j->>'sku')) having count(*)>1)
 or exists(select from jsonb_array_elements(p_rows) j join public.products p on lower(trim(j->>'sku')) in(lower(p.sku),lower(p.code)) where p.organization_id=org and p.deleted_at is null)
 then raise exception 'باركود مكرر في الملف أو المخزون'; end if;
 for r in select * from jsonb_to_recordset(p_rows) as x(name text,sku text,cost numeric,price numeric,qty integer,carton integer,dozen boolean,expiry date) loop
  if coalesce(length(trim(r.name)),0) not between 1 and 150 or coalesce(length(trim(r.sku)),0) not between 1 and 64
   or r.price is null or r.price not between 0 and 999999999999 or r.cost is null or r.cost not between 0 and 999999999999
   or r.qty is null or r.qty not between 0 and 1000000 then raise exception 'راجع أسماء المنتجات والكميات والأسعار'; end if;
  insert into public.products(organization_id,user_id,name,sku,code,unit,cost_price,sell_price,quantity,carton_size,dozen_enabled,expiry_date)
   values(org,auth.uid(),trim(r.name),trim(r.sku),trim(r.sku),'قطعة',r.cost,r.price,r.qty,r.carton,coalesce(r.dozen,false),r.expiry) returning id into pid;
  insert into public.product_warehouse_stock(organization_id,user_id,product_id,warehouse_id,quantity,avg_cost)
   values(org,auth.uid(),pid,p_warehouse,r.qty,r.cost) on conflict(product_id,warehouse_id) do update set quantity=excluded.quantity,avg_cost=excluded.avg_cost;
  perform public.sync_product_total(pid);
  n:=n+1;
 end loop;
 return n;
end $$;

create function public.setup_register(p_store uuid,p_warehouse uuid,p_drawer uuid,p_currency text)
returns void language plpgsql security definer set search_path='' as $$
declare org uuid:=public.get_my_org_id(); base text;
begin
 if public.controls_owner() is not true or org is null or org is distinct from p_store then raise exception 'لصاحب المتجر فقط'; end if;
 perform pg_advisory_xact_lock(hashtextextended(org::text,47));
 select coalesce(s.default_currency,'IQD') into base from public.organization_settings s where s.user_id=auth.uid() for update;
 if base is null or p_currency is distinct from base then raise exception 'راجع عملة المتجر'; end if;
 if p_warehouse is null then
  if exists(select from public.warehouses where organization_id=org and deleted_at is null) then raise exception 'حدّث قائمة المخازن'; end if;
  insert into public.warehouses(name,organization_id,user_id,is_default) values('المخزن الرئيسي',org,auth.uid(),true) returning id into p_warehouse;
 end if;
 if p_drawer is null then
  if exists(select from public.treasuries where organization_id=org and currency=base) then raise exception 'حدّث قائمة الصناديق'; end if;
  insert into public.treasuries(name,organization_id,user_id,currency,balance,is_default) values('الصندوق الرئيسي',org,auth.uid(),base,0,false) returning id into p_drawer;
 end if;
 update public.warehouses set is_default=false where organization_id=org and is_default and id<>p_warehouse;
 update public.warehouses set is_default=true where organization_id=org and id=p_warehouse and deleted_at is null;
 if not found then raise exception 'المخزن غير متاح'; end if;
 update public.treasuries set is_default=false where organization_id=org and is_default and id<>p_drawer;
 update public.treasuries set is_default=true where organization_id=org and id=p_drawer and currency=base;
 if not found then raise exception 'الصندوق غير متاح'; end if;
end $$;
revoke all on function public.import_catalog(uuid,uuid,jsonb), public.setup_register(uuid,uuid,uuid,text) from public,anon;
grant execute on function public.import_catalog(uuid,uuid,jsonb), public.setup_register(uuid,uuid,uuid,text) to authenticated;
commit;
