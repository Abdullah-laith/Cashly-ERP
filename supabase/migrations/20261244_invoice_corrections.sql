-- Invoice corrections. Apply as a transaction after 20261241. No grants inferred from delete_records.
begin;
set local lock_timeout='3s';
-- All browser edits go through transactional RPCs. A permissive older RLS policy
-- must not turn delete permission into direct invoice / item write access.
create policy invoice_edit_via_rpc on public.invoices as restrictive for update to authenticated using(false);
create policy line_edit_via_rpc on public.invoice_items as restrictive for update to authenticated using(false);
create policy line_add_via_rpc on public.invoice_items as restrictive for insert to authenticated with check(false);
create policy line_delete_via_rpc on public.invoice_items as restrictive for delete to authenticated using(false);
create policy invoice_delete_via_rpc on public.invoices as restrictive for delete to authenticated using(false);

create table public.invoice_corrections(
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null, invoice_id uuid not null, requested_by uuid not null, requested_name text,
 original jsonb not null, proposed jsonb not null, reason text not null check(length(reason) between 1 and 300),
 state text not null check(state in ('pending','approved','rejected','direct')),
 created_at timestamptz not null default now(), decided_by uuid, decided_at timestamptz
);
create unique index one_open_correction on public.invoice_corrections(invoice_id) where state='pending';
create index store_corrections on public.invoice_corrections(organization_id,state,created_at);
alter table public.invoice_corrections enable row level security;
revoke all on public.invoice_corrections from public,anon,authenticated;
grant select on public.invoice_corrections to authenticated;

create function public.can_review_invoice_edits() returns boolean language sql stable security definer set search_path='' as $$
 select public.is_my_account_active() and public.has_staff_permission('view_sales') and public.has_staff_permission('approve_invoice_edits')
 and (exists(select 1 from public.organizations where id=public.get_my_org_id() and owner_id=auth.uid()) or exists(select 1 from public.user_profiles where id=auth.uid() and is_active and role in ('manager','owner','admin')
 and organization_id=public.get_my_org_id()))
$$;
create policy read_corrections on public.invoice_corrections for select to authenticated using (
 organization_id=public.get_my_org_id() and public.has_staff_permission('view_sales') and
 (requested_by=auth.uid() or public.can_review_invoice_edits())
);

-- Only managers explicitly granted store-wide editing, and the store principals, use the full editor.
create or replace function public.edit_invoice_atomic(p_invoice_id uuid,p_payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
 if public.is_my_account_active() is not true or not coalesce(public.has_staff_permission('view_sales') and public.has_staff_permission('edit_invoices')
   and public.is_manager_or_above(),false) then raise exception 'لا تملك صلاحية تعديل الفواتير'; end if;
 return public.edit_invoice_atomic__impl(p_invoice_id,p_payload);
end $$;
revoke all on function public.edit_invoice_atomic__impl(uuid,jsonb) from public,anon,authenticated;

-- Older installations allowed managers to delete unconditionally. Preserve the deployed signatures.
do $$
declare f record;
begin
 for f in select oid,proname,prosrc from pg_proc where pronamespace='public'::regnamespace
 and proname in ('soft_delete_invoice_atomic','restore_invoice_atomic') loop
   if f.prosrc like '%public.is_manager_or_above() OR public.has_staff_permission(''delete_records'')%' then
    execute replace(pg_get_functiondef(f.oid),'public.is_manager_or_above() OR public.has_staff_permission(''delete_records'')','public.has_staff_permission(''delete_records'')');
   elsif f.prosrc not like '%delete_records%' or f.prosrc like '%is_manager_or_above%' then
    raise exception 'Check deployed deletion guard for %',f.proname;
   end if;
 end loop;
end $$;

-- A server-created snapshot prevents a stale approval from overwriting later changes.
create function public.invoice_correction_source(p_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('version',i.xmin::text,'number',i.invoice_number,'name',i.customer_name,
 'phone',i.customer_phone,'total',i.total_amount,'items',(select jsonb_agg(jsonb_build_object(
 'product_id',l.product_id,'label',p.name,'price',l.price,'quantity',l.quantity) order by l.product_id)
 from public.invoice_items l join public.products p on p.id=l.product_id and p.organization_id=i.organization_id where l.invoice_id=i.id))
 from public.invoices i where i.id=p_id and i.organization_id=public.get_my_org_id()
 and (i.user_id=auth.uid() or public.can_review_invoice_edits())
 and public.has_staff_permission('view_sales') and i.deleted_at is null and coalesce(i.status,'completed')='completed'
$$;

-- Use the same stock and treasury transaction as the existing editor. No new items,
-- changed prices, discounts, payment conversions or credit adjustments by cashiers.
create function public.process_invoice_correction(p_invoice uuid,p_original jsonb,p_proposed jsonb,p_reason text,
 p_request uuid default null,p_accept boolean default null) returns text
language plpgsql security definer set search_path='' as $$
declare
 actor uuid:=auth.uid(); org uuid:=public.get_my_org_id(); inv public.invoices;
 req public.invoice_corrections; employee public.user_profiles; current_doc jsonb;
 mode text; items jsonb; candidate jsonb; result jsonb; costs jsonb; amount numeric;
begin
 if public.is_my_account_active() is not true or actor is null or org is null or public.has_staff_permission('view_sales') is not true then raise exception 'غير مسموح'; end if;
 if p_request is not null then
   if public.can_review_invoice_edits() is not true or p_accept is null then raise exception 'غير مسموح'; end if;
   select * into req from public.invoice_corrections where id=p_request and organization_id=org and state='pending' and requested_by<>actor for update;
   if not found then raise exception 'الطلب غير متاح أو تمت مراجعته'; end if;
   if not p_accept then
    update public.invoice_corrections set state='rejected',decided_by=actor,decided_at=now() where id=req.id;
    return 'rejected';
   end if;
   p_invoice:=req.invoice_id; p_original:=req.original; p_proposed:=req.proposed; p_reason:=req.reason;
 end if;
 select * into employee from public.user_profiles where id=coalesce(req.requested_by,actor) and organization_id=org and is_active for share;
 if not found or not coalesce(employee.permissions @> '{"view_sales":true,"pos_sell":true}',false) then raise exception 'تعذر التحقق من صلاحية الموظف'; end if;
 mode:=case when employee.permissions @> '{"request_invoice_edit":true}' then 'pending'
            when employee.permissions @> '{"edit_own_invoices":true}' then 'direct' end;
 if mode is null or (p_request is not null and mode<>'pending') then raise exception 'صلاحية التصحيح غير متاحة'; end if;
 select * into inv from public.invoices where id=p_invoice and organization_id=org and user_id=employee.id for update;
 if not found then raise exception 'الفاتورة غير متاحة لهذا الموظف'; end if;
 if p_request is null and exists(select 1 from public.invoice_corrections where invoice_id=inv.id and state='pending') then raise exception 'يوجد طلب قيد المراجعة'; end if;
 perform 1 from public.invoice_items where invoice_id=inv.id for update;
 current_doc:=public.invoice_correction_source(inv.id);
 if current_doc is null or p_original is distinct from current_doc then raise exception 'تغيّرت الفاتورة. حدّث السجل قبل التصحيح'; end if;
 if length(btrim(coalesce(p_reason,''))) not between 1 and 300 or length(p_proposed->>'name')>120 or length(p_proposed->>'phone')>32
 or jsonb_typeof(p_proposed->'items') is distinct from 'array' then raise exception 'بيانات التصحيح غير صالحة'; end if;
 items:=p_proposed->'items';
 if jsonb_array_length(items)=0 or jsonb_array_length(items)<>(select count(*) from public.invoice_items where invoice_id=inv.id)
 or (select count(distinct x->>'product_id') from jsonb_array_elements(items) x)<>jsonb_array_length(items)
 or exists(select 1 from jsonb_array_elements(items) x where jsonb_typeof(x->'quantity') is distinct from 'number'
 or (x->>'quantity')::numeric not between 0.001 and 1000000 or not exists(select 1 from jsonb_array_elements(current_doc->'items') y where x-'quantity'=y-'quantity'))
 then raise exception 'راجع الأصناف والكميات'; end if;
 candidate:=jsonb_build_object('name',coalesce(p_proposed->>'name',''),'phone',coalesce(p_proposed->>'phone',''),'items',items);
 if items=current_doc->'items' and candidate->>'name'=coalesce(inv.customer_name,'') and candidate->>'phone'=coalesce(inv.customer_phone,'') then raise exception 'لم يتم تغيير أي حقل'; end if;
 if items<>current_doc->'items' then
   if coalesce(inv.payment_type,'') not in ('cash','نقدي') or coalesce(inv.payment_method,'cash')<>'cash'
    or coalesce((to_jsonb(inv)->>'received_amount')::numeric,inv.total_amount)<>inv.total_amount
    or coalesce((to_jsonb(inv)->>'exchange_rate')::numeric,1) not in (0,1)
    or coalesce(inv.remaining_debt,0)<>0 or inv.warehouse_id is null or coalesce(inv.discount_amount,0)<>0
    or coalesce(inv.shipping_amount,0)<>0 or inv.total_amount is distinct from
     (select sum(price*quantity) from public.invoice_items where invoice_id=inv.id)
   then raise exception 'تغيير الكمية متاح للبيع الكاش البسيط فقط. راجع المدير'; end if;
   select sum((x->>'price')::numeric*(x->>'quantity')::numeric) into amount from jsonb_array_elements(items) x;
 else amount:=inv.total_amount; end if;
 candidate:=candidate||jsonb_build_object('total',amount);
 if mode='direct' or p_request is not null then
   if items=current_doc->'items' then
    update public.invoices set customer_name=candidate->>'name',customer_phone=candidate->>'phone' where id=inv.id;
   else
    select jsonb_object_agg(product_id::text,cost_price) into costs from public.invoice_items where invoice_id=inv.id;
    result:=public.edit_invoice_atomic__impl(inv.id,jsonb_build_object('items',items,'customer_name',candidate->>'name','customer_phone',candidate->>'phone'));
    -- The legacy editor revalues every line. Corrections retain the sale's historical cost.
    update public.invoice_items set cost_price=(costs->>product_id::text)::numeric
     where invoice_id=inv.id and cost_price is distinct from (costs->>product_id::text)::numeric;
    if to_jsonb(inv)->>'received_amount' is not null then
      update public.invoices set received_amount=amount where id=inv.id;
    end if;
    if (result->>'total_amount')::numeric is distinct from amount then raise exception 'تعذّر مطابقة المبلغ'; end if;
   end if;
 end if;
 if p_request is null then
  insert into public.invoice_corrections(organization_id,invoice_id,requested_by,requested_name,original,proposed,reason,state,decided_by,decided_at)
   values(org,inv.id,actor,to_jsonb(employee)->>'full_name',current_doc,candidate,btrim(p_reason),mode,case when mode='direct' then actor end,case when mode='direct' then now() end);
  return mode;
 end if;
 update public.invoice_corrections set state='approved',decided_by=actor,decided_at=now() where id=req.id;
 return 'approved';
end $$;
revoke all on function public.can_review_invoice_edits(), public.edit_invoice_atomic(uuid,jsonb), public.invoice_correction_source(uuid), public.process_invoice_correction(uuid,jsonb,jsonb,text,uuid,boolean) from public,anon;
grant execute on function public.can_review_invoice_edits(), public.edit_invoice_atomic(uuid,jsonb), public.invoice_correction_source(uuid), public.process_invoice_correction(uuid,jsonb,jsonb,text,uuid,boolean) to authenticated;
notify pgrst,'reload schema';
commit;
