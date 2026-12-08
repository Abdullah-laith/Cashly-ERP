-- Performance advisor (auth_rls_initplan): wrap auth.uid() in (select auth.uid()) inside every public RLS policy,
-- so Postgres evaluates it once per query instead of once per row. Same logic, no data changes.
-- Re-runnable: policies already wrapped (deparsed as "SELECT auth.uid()") are skipped.
do $$
declare
  p record;
begin
  for p in
    select tablename, policyname, qual, with_check
    from pg_policies
    where schemaname = 'public'
      and coalesce(qual, '') || coalesce(with_check, '') like '%auth.uid()%'
      and coalesce(qual, '') || coalesce(with_check, '') not like '%SELECT auth.uid()%'
  loop
    execute format('alter policy %I on public.%I%s%s', p.policyname, p.tablename,
      case when p.qual is not null then ' using (' || replace(p.qual, 'auth.uid()', '(select auth.uid())') || ')' else '' end,
      case when p.with_check is not null then ' with check (' || replace(p.with_check, 'auth.uid()', '(select auth.uid())') || ')' else '' end);
  end loop;
end $$;
