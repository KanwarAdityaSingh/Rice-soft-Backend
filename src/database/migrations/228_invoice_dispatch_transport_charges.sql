-- Itemized transport / handling charges on invoice dispatches (sales + godown transfers).

DO $$ BEGIN
  CREATE TYPE invoice_dispatch_transport_charge_kind AS ENUM (
    'transportation',
    'loading',
    'unloading',
    'bilty',
    'other'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE invoice_dispatch_charge_amount_mode AS ENUM ('per_bag', 'lumpsum');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS invoice_dispatch_transport_charges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_dispatch_id UUID NOT NULL REFERENCES invoice_dispatches(id) ON DELETE CASCADE,
  charge_kind invoice_dispatch_transport_charge_kind NOT NULL,
  custom_name VARCHAR(255),
  rate DECIMAL(12, 2) NOT NULL CHECK (rate >= 0),
  amount_mode invoice_dispatch_charge_amount_mode NOT NULL,
  bag_count INTEGER CHECK (bag_count IS NULL OR bag_count >= 0),
  amount DECIMAL(12, 2) NOT NULL CHECK (amount >= 0),
  sort_order SMALLINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT invoice_dispatch_transport_charges_other_name_chk CHECK (
    charge_kind <> 'other' OR (custom_name IS NOT NULL AND TRIM(custom_name) <> '')
  )
);

CREATE INDEX IF NOT EXISTS idx_invoice_dispatch_transport_charges_dispatch
  ON invoice_dispatch_transport_charges (invoice_dispatch_id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_invoice_dispatch_transport_charges_unique_fixed_kind
  ON invoice_dispatch_transport_charges (invoice_dispatch_id, charge_kind)
  WHERE charge_kind <> 'other';

COMMENT ON TABLE invoice_dispatch_transport_charges IS
  'Freight and handling breakdown for invoice dispatches. Header transportation_cost remains freight-only (transportation row); expense totals use sum(amount) of all rows.';

-- Backfill legacy single transportation_cost as one lumpsum transportation row.
INSERT INTO invoice_dispatch_transport_charges (
  invoice_dispatch_id,
  charge_kind,
  rate,
  amount_mode,
  amount,
  sort_order
)
SELECT
  id,
  'transportation',
  transportation_cost,
  'lumpsum',
  transportation_cost,
  0
FROM invoice_dispatches
WHERE transportation_cost IS NOT NULL
  AND transportation_cost > 0
  AND NOT EXISTS (
    SELECT 1
    FROM invoice_dispatch_transport_charges c
    WHERE c.invoice_dispatch_id = invoice_dispatches.id
  );
