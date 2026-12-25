-- Store administration used by the super admin page (service role only).

-- 1. The settings copy of the subscription refused "lifetime" and "suspended", so both always ended with an error text.
alter table public.organization_settings drop constraint if exists organization_settings_subscription_status;
alter table public.organization_settings add constraint organization_settings_subscription_status
  check (subscription_status is null or subscription_status in ('trial','active','lifetime','expired','suspended')) not valid;

-- 2. Deleting a store removed its logins one by one and could stop half way with part of the invoices gone.
--    Everything now goes in one transaction; the logins to remove are returned to the caller.
create or replace function public.admin_delete_store(p_org uuid) returns uuid[]
language plpgsql security definer set search_path = public as $$
declare t text; own uuid; members uuid[];
begin
  select owner_id into own from organizations where id = p_org for update;
  if not found then raise exception 'المتجر غير موجود' using errcode = 'P0001'; end if;
  select coalesce(array_agg(id), '{}') into members from user_profiles
    where organization_id = p_org or (id = own and organization_id is null);
  if exists (select 1 from user_profiles where id = any(members) and is_super_admin) then
    raise exception 'لا يمكن حذف متجر السوبر أدمن' using errcode = '42501';
  end if;
  foreach t in array array['invoice_corrections','pos_exchanges','sale_exceptions','sale_limits','stock_counts',
    'cash_closings','drawer_shifts','installment_items','installments','invoice_items','vouchers','sales_invoices','invoices',
    'purchases','journal_entry_lines','journal_entries','ledger','expenses','product_warehouse_stock','products',
    'suppliers','customers','brands','categories','unit_templates','accounts','chart_of_accounts','treasuries','warehouses'] loop
    execute format('delete from public.%I where organization_id = $1', t) using p_org;
  end loop;
  delete from organization_settings where organization_id = p_org;
  delete from organizations where id = p_org;
  delete from audit_logs where organization_id = p_org; -- last: the deletes above are logged too
  return members;
end $$;

-- 3. Counts for the stores list in one query instead of four per store.
create or replace function public.admin_store_counts() returns table (organization_id uuid, invoices bigint, products bigint)
language sql stable security definer set search_path = public as $$
  select o.id, (select count(*) from invoices i where i.organization_id = o.id), (select count(*) from products p where p.organization_id = o.id)
  from organizations o $$;

revoke all on function public.admin_delete_store(uuid), public.admin_store_counts() from public, anon, authenticated;
grant execute on function public.admin_delete_store(uuid), public.admin_store_counts() to service_role;

-- 4. Product pictures from an iPhone: Safari cannot write WebP, so the page sends JPEG there.
alter table public.products drop constraint if exists products_image_path_own_folder;
alter table public.products add constraint products_image_path_own_folder check (image_path is null
  or image_path ~ ('^' || coalesce(organization_id::text, 'no-org') || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(webp|jpg)$'));
update storage.buckets set allowed_mime_types = array['image/webp','image/jpeg'] where id = 'product-images';
drop policy if exists "product images inventory upload" on storage.objects;
create policy "product images inventory upload" on storage.objects for insert to authenticated with check (
  bucket_id = 'product-images'
  and (storage.foldername(name))[1] = (select public.get_my_org_id())::text
  and name ~ '^[0-9a-f-]{36}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(webp|jpg)$'
  and (select public.is_my_account_active()) and (select public.has_staff_permission('manage_inventory')));
