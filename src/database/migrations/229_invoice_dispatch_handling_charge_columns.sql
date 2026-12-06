-- Handling charges on invoice_dispatches (same style as transportation_cost).
-- loading / unloading = rate per bag; bilty = lumpsum per bill; other = JSON array.

ALTER TABLE invoice_dispatches
  ADD COLUMN IF NOT EXISTS loading_charge DECIMAL(12, 2),
  ADD COLUMN IF NOT EXISTS unloading_charge DECIMAL(12, 2),
  ADD COLUMN IF NOT EXISTS bilty_charge DECIMAL(12, 2),
  ADD COLUMN IF NOT EXISTS other_transport_charges JSONB NOT NULL DEFAULT '[]'::jsonb;

COMMENT ON COLUMN invoice_dispatches.loading_charge IS 'Loading charge lumpsum for this dispatch bill';
COMMENT ON COLUMN invoice_dispatches.unloading_charge IS 'Unloading charge lumpsum for this dispatch bill';
COMMENT ON COLUMN invoice_dispatches.bilty_charge IS 'Bilty / LR charge lumpsum per dispatch bill';
COMMENT ON COLUMN invoice_dispatches.other_transport_charges IS 'JSON array of { name, amount } lumpsum lines';

-- Migrate from invoice_dispatch_transport_charges if migration 228 was applied
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'invoice_dispatch_transport_charges'
  ) THEN
    UPDATE invoice_dispatches d
    SET
      loading_charge = agg.loading_amount,
      unloading_charge = agg.unloading_amount,
      bilty_charge = agg.bilty_amount,
      other_transport_charges = COALESCE(agg.other_json, '[]'::jsonb)
    FROM (
      SELECT
        c.invoice_dispatch_id,
        MAX(CASE WHEN c.charge_kind = 'loading' THEN c.amount END) AS loading_amount,
        MAX(CASE WHEN c.charge_kind = 'unloading' THEN c.amount END) AS unloading_amount,
        MAX(CASE WHEN c.charge_kind = 'bilty' THEN c.amount END) AS bilty_amount,
        (
          SELECT COALESCE(jsonb_agg(
            jsonb_build_object(
              'name', o.custom_name,
              'amount', o.amount
            ) ORDER BY o.sort_order, o.created_at
          ), '[]'::jsonb)
          FROM invoice_dispatch_transport_charges o
          WHERE o.invoice_dispatch_id = c.invoice_dispatch_id
            AND o.charge_kind = 'other'
        ) AS other_json
      FROM invoice_dispatch_transport_charges c
      GROUP BY c.invoice_dispatch_id
    ) agg
    WHERE d.id = agg.invoice_dispatch_id;

    -- Freight stays on transportation_cost (header); drop line-item table
    DROP TABLE invoice_dispatch_transport_charges;
  END IF;
END $$;

DROP TYPE IF EXISTS invoice_dispatch_transport_charge_kind;
DROP TYPE IF EXISTS invoice_dispatch_charge_amount_mode;
