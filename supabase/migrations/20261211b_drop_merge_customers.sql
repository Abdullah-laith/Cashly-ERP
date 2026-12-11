-- merge_customers failed whenever a merged customer had a balance, and nothing in the app or DB calls it.
-- Removing it instead of fixing it; no data is touched.
DROP FUNCTION IF EXISTS public.merge_customers(uuid, uuid[]);
