-- Cashly: single-currency cashbox settings and Z-report history.
ALTER TABLE organization_settings ADD COLUMN IF NOT EXISTS supports_usd_pricing BOOLEAN DEFAULT FALSE;
ALTER TABLE organization_settings ADD COLUMN IF NOT EXISTS usd_exchange_rate NUMERIC(19,4) DEFAULT 1500;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS payment_currency VARCHAR(10);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS exchange_rate NUMERIC(19,4);

CREATE TABLE IF NOT EXISTS cash_closings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID,
  employee_name TEXT NOT NULL,
  expected_balance NUMERIC(19,4) NOT NULL DEFAULT 0,
  actual_balance NUMERIC(19,4) NOT NULL DEFAULT 0,
  difference NUMERIC(19,4) NOT NULL DEFAULT 0,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE cash_closings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "cash closings authenticated access" ON cash_closings;
CREATE POLICY "cash closings authenticated access" ON cash_closings FOR ALL TO authenticated USING (true) WITH CHECK (true);
