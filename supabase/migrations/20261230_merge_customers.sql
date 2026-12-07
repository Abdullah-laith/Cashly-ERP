-- Merge duplicate customers into one, inside the caller's store. Nothing is hard-deleted:
-- merged rows go to the trash with balance 0, and the audit log keeps what moved.
create or replace function public.merge_customers(p_keep uuid, p_merge uuid[]) returns jsonb
language plpgsql security invoker set search_path = public as $$
declare
  v_keep public.customers;
  v_ids uuid[];
  v_found int;
  v_moved uuid[];
  v_balance numeric;
begin
  if auth.uid() is null then raise exception 'يجب تسجيل الدخول أولاً'; end if;
  if not (public.has_staff_permission('manage_customers') and public.has_staff_permission('delete_records')) then
    raise exception 'ليست لديك صلاحية دمج العملاء';
  end if;

  select array_agg(distinct id) into v_ids from unnest(p_merge) as id where id is distinct from p_keep;
  if coalesce(array_length(v_ids, 1), 0) = 0 then raise exception 'اختر عميلاً واحداً على الأقل للدمج'; end if;

  select * into v_keep from public.customers where id = p_keep and deleted_at is null for update;
  if v_keep.id is null then raise exception 'العميل المراد الإبقاء عليه غير موجود'; end if;

  perform 1 from public.customers where id = any(v_ids) for update;
  select count(*) into v_found from public.customers
  where id = any(v_ids) and deleted_at is null and organization_id is not distinct from v_keep.organization_id;
  if v_found <> array_length(v_ids, 1) then raise exception 'كل العملاء يجب أن يكونوا من نفس المتجر وغير محذوفين'; end if;

  with moved as (update public.invoices set customer_id = p_keep where customer_id = any(v_ids) returning id)
  select array_agg(id) into v_moved from moved;
  update public.installments set customer_id = p_keep where customer_id = any(v_ids);
  update public.sales_invoices set customer_id = p_keep where customer_id = any(v_ids);
  update public.vouchers set account_id = p_keep where account_id = any(v_ids);

  select coalesce(sum(balance), 0) into v_balance from public.customers where id = any(v_ids);
  update public.customers k set
    balance = coalesce(k.balance, 0) + v_balance,
    last_invoice_date = greatest(k.last_invoice_date, (select max(m.last_invoice_date) from public.customers m where m.id = any(v_ids))),
    phone = coalesce(nullif(k.phone, ''), (select m.phone from public.customers m where m.id = any(v_ids) and nullif(m.phone, '') is not null order by m.created_at limit 1)),
    address = coalesce(nullif(k.address, ''), (select m.address from public.customers m where m.id = any(v_ids) and nullif(m.address, '') is not null order by m.created_at limit 1)),
    governorate = coalesce(nullif(k.governorate, ''), (select m.governorate from public.customers m where m.id = any(v_ids) and nullif(m.governorate, '') is not null order by m.created_at limit 1))
  where k.id = p_keep
  returning * into v_keep;
  update public.customers set balance = 0, deleted_at = now(), deleted_by = auth.uid() where id = any(v_ids);

  insert into public.audit_logs (organization_id, user_id, action, entity_type, entity_id, details)
  values (v_keep.organization_id, auth.uid(), 'merge_customers', 'customer', p_keep::text,
          jsonb_build_object('kept', p_keep, 'merged', v_ids, 'moved_invoices', coalesce(v_moved, '{}'), 'moved_balance', v_balance));

  return jsonb_build_object('customer', to_jsonb(v_keep), 'merged', array_length(v_ids, 1), 'moved_invoices', coalesce(array_length(v_moved, 1), 0));
end $$;

revoke execute on function public.merge_customers(uuid, uuid[]) from public, anon;
grant execute on function public.merge_customers(uuid, uuid[]) to authenticated;

-- One active customer per phone per store (after the duplicate check found none left).
create unique index if not exists customers_org_phone_key on public.customers (organization_id, public.normalize_customer_phone(phone)) where deleted_at is null and public.normalize_customer_phone(phone) <> '';
