-- Customer matching keys; keep in sync with lib/customer-normalization.ts.
create or replace function public.normalize_customer_name(p text) returns text
language sql immutable parallel safe set search_path = '' as $$
  select lower(regexp_replace(regexp_replace(translate(normalize(coalesce(p, ''), NFKC), 'أإآةى', 'اااهي'), '[ً-ٰ]', '', 'g'), '\s+', '', 'g'))
$$;

create or replace function public.normalize_customer_phone(p text) returns text
language sql immutable parallel safe set search_path = '' as $$
  with d as (
    select regexp_replace(regexp_replace(translate(normalize(coalesce(p, ''), NFKC), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), '\D', '', 'g'), '^00', '') as v
  )
  select case when v ~ '^964\d{10}$' then '0' || substr(v, 4) when v ~ '^7\d{9}$' then '0' || v else v end from d
$$;

-- Returns {customer, created}. Phone wins; a name alone matches only when one side has no phone,
-- because two different people can share a name.
create or replace function public.find_or_create_customer(
  p_name text,
  p_phone text default null,
  p_address text default null,
  p_governorate text default null,
  p_customer_type text default 'in_store'
) returns jsonb
language plpgsql security invoker set search_path = public as $$
declare
  v_org uuid := public.get_my_org_id();
  v_user uuid := auth.uid();
  v_phone text := public.normalize_customer_phone(p_phone);
  v_name text := public.normalize_customer_name(p_name);
  v_customer public.customers;
begin
  if v_user is null then raise exception 'يجب تسجيل الدخول أولاً'; end if;
  if v_phone = '' and v_name = '' then raise exception 'اكتب اسم أو هاتف الزبون'; end if;

  -- Two tills adding the same new customer at once must not create two rows.
  perform pg_advisory_xact_lock(hashtext('customer:' || coalesce(v_org::text, v_user::text)));

  if v_phone <> '' then
    select * into v_customer from public.customers c
    where c.deleted_at is null
      and (c.organization_id = v_org or (v_org is null and c.organization_id is null and c.user_id = v_user))
      and public.normalize_customer_phone(c.phone) = v_phone
    order by c.created_at limit 1;
  end if;

  if v_customer.id is null and v_name <> '' then
    select * into v_customer from public.customers c
    where c.deleted_at is null
      and (c.organization_id = v_org or (v_org is null and c.organization_id is null and c.user_id = v_user))
      and public.normalize_customer_name(c.name) = v_name
      and (v_phone = '' or public.normalize_customer_phone(c.phone) = '')
    order by c.created_at limit 1;
  end if;

  if v_customer.id is not null then
    -- Only fill what is missing; never overwrite saved details from a till.
    if (v_phone <> '' and public.normalize_customer_phone(v_customer.phone) = '')
       or (nullif(trim(p_address), '') is not null and nullif(trim(v_customer.address), '') is null) then
      update public.customers
      set phone = coalesce(nullif(phone, ''), nullif(v_phone, '')),
          address = coalesce(nullif(trim(address), ''), nullif(trim(p_address), ''))
      where id = v_customer.id
      returning * into v_customer;
    end if;
    return jsonb_build_object('customer', to_jsonb(v_customer), 'created', false);
  end if;

  insert into public.customers (name, phone, address, governorate, customer_type, organization_id, user_id)
  values (
    coalesce(nullif(regexp_replace(trim(coalesce(p_name, '')), '\s+', ' ', 'g'), ''), v_phone),
    nullif(v_phone, ''),
    nullif(trim(p_address), ''),
    nullif(trim(p_governorate), ''),
    coalesce(nullif(p_customer_type, ''), 'in_store'),
    v_org,
    v_user
  )
  returning * into v_customer;
  return jsonb_build_object('customer', to_jsonb(v_customer), 'created', true);
end $$;

revoke execute on function public.find_or_create_customer(text, text, text, text, text) from public, anon;
grant execute on function public.find_or_create_customer(text, text, text, text, text) to authenticated;
