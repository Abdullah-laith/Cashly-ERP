-- What was paid to one supplier, for the supplier statement. Vouchers stay readable by whoever manages the finances;
-- whoever buys sees only these rows of the supplier they deal with.
create function public.supplier_payments(p_supplier uuid) returns table(id uuid, amount numeric, how text, note text, at timestamptz)
language sql stable security definer set search_path = '' as $$
  select v.id, v.amount, v.payment_method::text, v.description::text, v.created_at from public.vouchers v
  where v.type = 'supplier_payment' and v.account_id = p_supplier and v.organization_id = public.get_my_org_id()
    and public.is_my_account_active() and public.has_staff_permission('manage_purchases') and public.has_staff_permission('view_cost_prices')
  order by v.created_at desc
$$;
revoke all on function public.supplier_payments(uuid) from public, anon;
grant execute on function public.supplier_payments(uuid) to authenticated;
notify pgrst, 'reload schema';
