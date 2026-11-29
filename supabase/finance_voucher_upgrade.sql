-- Cashly voucher details upgrade. Safe to run more than once.
ALTER TABLE public.vouchers ADD COLUMN IF NOT EXISTS category TEXT;
ALTER TABLE public.vouchers ADD COLUMN IF NOT EXISTS payment_method TEXT;
ALTER TABLE public.vouchers ADD COLUMN IF NOT EXISTS transaction_date DATE DEFAULT CURRENT_DATE;
ALTER TABLE public.vouchers ADD COLUMN IF NOT EXISTS organization_id UUID;

NOTIFY pgrst, 'reload schema';
