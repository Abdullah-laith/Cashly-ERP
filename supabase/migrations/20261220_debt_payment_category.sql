-- Debt-collection receipts (created by the record_debt_payment* RPCs) get category 'تسديد دين'.
-- A trigger keeps the RPCs untouched; the UPDATE backfills legacy rows.
CREATE OR REPLACE FUNCTION public.vouchers_default_debt_category()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.type = 'receipt' AND (NEW.category IS NULL OR NEW.category IN ('', 'عام'))
     AND NEW.description LIKE 'تحصيل دفعة من العميل%' THEN
    NEW.category := 'تسديد دين';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS vouchers_default_debt_category ON public.vouchers;
CREATE TRIGGER vouchers_default_debt_category
BEFORE INSERT ON public.vouchers
FOR EACH ROW EXECUTE FUNCTION public.vouchers_default_debt_category();

UPDATE public.vouchers
SET category = 'تسديد دين'
WHERE type = 'receipt'
  AND (category IS NULL OR category IN ('', 'عام'))
  AND description LIKE 'تحصيل دفعة من العميل%';
