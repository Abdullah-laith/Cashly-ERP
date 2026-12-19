-- Preserve the deployed wrapper's permission checks, transaction and grants.
DO $migration$
DECLARE
  original text := pg_get_functiondef('public.create_sale_atomic(jsonb)'::regprocedure);
  old_list text := $old$p_payload ->> 'payment_method' IN ('cash', 'qi_card', 'zain_cash', 'balance')$old$;
  new_list text := $new$p_payload ->> 'payment_method' IN ('cash', 'qi_card', 'zain_cash', 'balance', 'asia_pay', 'fib')$new$;
BEGIN
  IF position(new_list in original) > 0 THEN RETURN; END IF;
  IF cardinality(string_to_array(original, old_list)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected create_sale_atomic payment method guard';
  END IF;
  EXECUTE replace(original, old_list, new_list);
END
$migration$;
