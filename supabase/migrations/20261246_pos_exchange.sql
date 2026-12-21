-- One original line and one replacement per operation, using the store's existing refund and sale paths.
begin;
set local lock_timeout='3s';
create table public.pos_exchanges(
 organization_id uuid not null,operation uuid not null,actor uuid not null,
 original uuid not null,replacement uuid not null unique, input jsonb not null,result jsonb not null,
 full_return boolean not null,created_at timestamptz not null default now(),
 primary key(organization_id,operation)
);
create index exchange_source on public.pos_exchanges(original);
alter table public.pos_exchanges enable row level security;
revoke all on public.pos_exchanges from public,anon,authenticated;

create function public.exchange_pos_item(p_operation uuid,p_invoice uuid,p_line uuid,p_quantity integer,
 p_product uuid,p_units integer,p_original_qty numeric,p_original_total numeric,p_price numeric,p_refund numeric,p_restore boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 org uuid:=public.get_my_org_id(); who uuid:=auth.uid(); inv public.invoices; line public.invoice_items;
 prior public.pos_exchanges; request jsonb; result_row jsonb; sale jsonb; returned jsonb;
 full_swap boolean; amount numeric; price numeric; method text; number text; before_cash numeric; after_cash numeric;
 currency_code text; reason text;
begin
 if org is null or who is null or public.is_my_account_active() is not true or
 (public.has_staff_permission('manage_returns') and public.has_staff_permission('view_sales')
 and public.has_staff_permission('pos_sell')) is not true then raise exception 'صلاحية البيع والإرجاع مطلوبة'; end if;
 if p_operation is null or p_quantity is null or p_quantity not between 1 and 1000000 or p_units is null
 or p_units not between 1 and 1000000 or p_restore is null then raise exception 'راجع الكميات'; end if;
 request:=jsonb_build_array(p_invoice,p_line,p_quantity,p_product,p_units,p_original_qty,p_original_total,p_price,p_refund,p_restore);
 perform pg_advisory_xact_lock(hashtextextended(p_operation::text,2));
 select * into prior from public.pos_exchanges where organization_id=org and operation=p_operation;
 if found then
  if prior.actor<>who or prior.input<>request then raise exception 'معرّف الاستبدال مستخدم'; end if;
  return prior.result;
 end if;
 select * into inv from public.invoices where id=p_invoice and organization_id=org and deleted_at is null for update;
 if not found or inv.status='returned' or inv.warehouse_id is null or inv.total_amount is distinct from p_original_total
 then raise exception 'الفاتورة غير متاحة أو تغيّرت، حدّث السجل'; end if;
 method:=coalesce(nullif(inv.payment_method,''),'cash');
 if inv.payment_type is null or inv.payment_type not in ('cash','نقدي') or coalesce(inv.remaining_debt,0)<>0
 or method not in ('cash','qi_card','zain_cash','fib','asia_pay','balance') or (method='cash')<>(inv.treasury_id is not null)
 then raise exception 'الاستبدال المباشر يتطلب فاتورة مدفوعة بطريقة معروفة'; end if;
 select * into line from public.invoice_items where invoice_id=inv.id and id=p_line for update;
 if not found or line.quantity is distinct from p_original_qty or p_quantity>line.quantity or line.product_id is null
 then raise exception 'تغيّر بند الفاتورة، أعد المحاولة'; end if;
 perform 1 from public.warehouses where id=inv.warehouse_id and organization_id=org and deleted_at is null;
 if not found then raise exception 'المخزن غير متاح'; end if;
 perform 1 from public.products where id in (p_product,line.product_id) and organization_id=org order by id for update;
 if not exists(select from public.products where id=line.product_id and organization_id=org)
 then raise exception 'المنتج الأصلي غير متاح'; end if;
 select sell_price into price from public.products where id=p_product and organization_id=org and deleted_at is null;
 if price is null or price<0 or price is distinct from p_price then raise exception 'تغيّر سعر البديل، أعد الاختيار'; end if;
 if p_product=line.product_id and p_restore then raise exception 'اختر بديلاً مختلفاً أو حدّد القطعة التالفة'; end if;
 if not exists(select from public.product_warehouse_stock where product_id=p_product and warehouse_id=inv.warehouse_id and organization_id=org and quantity>=p_units)
 then raise exception 'كمية البديل غير كافية'; end if;
 if inv.customer_id is not null and not exists(select from public.customers where id=inv.customer_id and organization_id=org and deleted_at is null)
 then raise exception 'راجع حساب الزبون'; end if;
 select coalesce(currency,'IQD') into currency_code from public.organizations where id=org;
 if method='cash' then
  select balance into before_cash from public.treasuries where id=inv.treasury_id and organization_id=org and currency=currency_code for update;
  if not found or before_cash is null then raise exception 'راجع صندوق الفاتورة'; end if;
 end if;
 number:='EX-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,16));
 reason:='استبدال · '||number;
 full_swap:=p_quantity=line.quantity and not exists(select from public.invoice_items where invoice_id=p_invoice and id<>p_line);
 if full_swap then
  returned:=public.return_invoice_atomic(p_invoice,reason,p_restore);
  amount:=inv.total_amount;
 else
  -- POS stores the absolute discount even when the cashier entered a percent.
  -- The partial-return function interprets percent as a rate; use the paid totals.
  if inv.discount_mode='percent' then
   update public.invoices set discount_mode='amount',
    discount_amount=greatest(0,subtotal_amount+coalesce(shipping_amount,0)-total_amount) where id=inv.id;
  end if;
  returned:=public.return_invoice_items_atomic(p_invoice,jsonb_build_array(jsonb_build_object('item_id',p_line,'quantity',p_quantity)),reason,p_restore);
  amount:=(returned->>'returned_value')::numeric;
 end if;
 if amount is null or amount<0 or amount>inv.total_amount or amount is distinct from p_refund
 then raise exception 'قيمة الإرجاع لا تطابق الفاتورة، لم يتم الاستبدال'; end if;
 sale:=public.create_sale_atomic(jsonb_build_object('organization_id',org,'invoice_number',number,'warehouse_id',inv.warehouse_id,
  'customer_id',inv.customer_id,'customer_name',coalesce(inv.customer_name,'عميل نقدي'),'customer_phone',inv.customer_phone,
  'customer_type',inv.customer_type,'payment_type','cash','payment_method',method,'treasury_id',inv.treasury_id,
  'payment_currency',currency_code,'exchange_rate',1,'received_amount',price*p_units,'remaining_debt',0,
  'discount_amount',0,'shipping_amount',0,'created_at',now(),'notes','استبدال من '||inv.invoice_number,
  'items',jsonb_build_array(jsonb_build_object('product_id',p_product,'quantity',p_units,'price',price))));
 if sale->>'id' is null or (sale->>'total_amount')::numeric is distinct from price*p_units then raise exception 'تعذر تأكيد البديل'; end if;
 if method='cash' then
  select balance into after_cash from public.treasuries where id=inv.treasury_id;
  if after_cash is distinct from before_cash+price*p_units-amount then raise exception 'لم يتطابق فرق الصندوق، تم إلغاء العملية'; end if;
 end if;
 result_row:=jsonb_build_object('number',number,'difference',price*p_units-amount);
 insert into public.pos_exchanges(organization_id,operation,actor,original,replacement,input,result,full_return)
 values(org,p_operation,who,inv.id,(sale->>'id')::uuid,request,result_row,full_swap);
 return result_row;
end $$;
revoke all on function public.exchange_pos_item(uuid,uuid,uuid,integer,uuid,integer,numeric,numeric,numeric,numeric,boolean) from public,anon;
grant execute on function public.exchange_pos_item(uuid,uuid,uuid,integer,uuid,integer,numeric,numeric,numeric,numeric,boolean) to authenticated;

-- Undoing just the original return would recreate sold stock without undoing the replacement.
create function public.keep_exchange_return() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if old.status='returned' and new.status is distinct from 'returned' and exists(select from public.pos_exchanges where original=old.id and full_return)
 then raise exception 'لا يمكن إلغاء إرجاع مرتبط باستبدال منفرداً'; end if;
 return new;
end $$;
revoke all on function public.keep_exchange_return() from public,anon,authenticated;
create trigger keep_exchange_return before update of status on public.invoices for each row execute function public.keep_exchange_return();
notify pgrst,'reload schema';
commit;
