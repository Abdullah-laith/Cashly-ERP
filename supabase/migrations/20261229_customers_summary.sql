-- Per-customer totals for the customers page; debt uses the same rule as src/lib/debts.ts.
create or replace view public.customers_summary with (security_invoker = true, security_barrier = true) as
select
  c.id as customer_id,
  count(i.id)::int as invoice_count,
  coalesce(sum(i.total_amount), 0) as total_purchases,
  coalesce(sum(greatest(0, coalesce(i.remaining_debt, case when i.payment_type in ('credit', 'آجل', 'دين') then i.total_amount else 0 end))), 0) as remaining_debt,
  max(i.created_at) as last_invoice_at
from public.customers c
left join public.invoices i on i.customer_id = c.id and i.deleted_at is null and i.status is distinct from 'returned'
where c.deleted_at is null
group by c.id;

grant select on public.customers_summary to authenticated;
revoke all on public.customers_summary from anon;
