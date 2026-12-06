-- Loading / unloading are stored as lumpsum amounts (like transportation_cost).
-- Frontend may derive them from per-bag × bags but sends the final amount only.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'invoice_dispatches' AND column_name = 'loading_rate_per_bag'
  ) THEN
    ALTER TABLE invoice_dispatches RENAME COLUMN loading_rate_per_bag TO loading_charge;
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'invoice_dispatches' AND column_name = 'unloading_rate_per_bag'
  ) THEN
    ALTER TABLE invoice_dispatches RENAME COLUMN unloading_rate_per_bag TO unloading_charge;
  END IF;
END $$;

ALTER TABLE invoice_dispatches
  ADD COLUMN IF NOT EXISTS loading_charge DECIMAL(12, 2),
  ADD COLUMN IF NOT EXISTS unloading_charge DECIMAL(12, 2);

COMMENT ON COLUMN invoice_dispatches.loading_charge IS 'Loading charge lumpsum for this dispatch bill';
COMMENT ON COLUMN invoice_dispatches.unloading_charge IS 'Unloading charge lumpsum for this dispatch bill';
COMMENT ON COLUMN invoice_dispatches.bilty_charge IS 'Bilty charge lumpsum for this dispatch bill';
COMMENT ON COLUMN invoice_dispatches.other_transport_charges IS
  'JSON array of { name, amount } — lumpsum lines only';
