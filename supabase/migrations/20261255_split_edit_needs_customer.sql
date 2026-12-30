-- An invoice paid in several ways can be fully paid and have no customer. Raising its total later would leave
-- a debt that belongs to nobody, so that edit is refused until the invoice has a customer.
do $$
declare
  src text := replace(pg_get_functiondef('public.edit_invoice_atomic__impl(uuid,jsonb)'::regprocedure), E'\r', '');
  was text := 'THEN new_total - paid ELSE 0 END;';
begin
  if (length(src) - length(replace(src, was, ''))) / length(was) <> 1 then raise exception 'edit_invoice_atomic__impl is not as expected'; end if;
  execute replace(src, was, was || '
  IF new_debt > old_debt AND inv.customer_id IS NULL AND inv.payments IS NOT NULL THEN RAISE EXCEPTION ''الفاتورة بدون زبون، ما ينضاف عليها دين. سوّي فاتورة ثانية بالزيادة''; END IF;');
end $$;
