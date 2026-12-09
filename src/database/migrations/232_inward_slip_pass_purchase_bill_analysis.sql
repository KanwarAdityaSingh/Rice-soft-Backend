-- Snapshot of purchase bill OCR + verification (set on upload-purchase-bill).

ALTER TABLE inward_slip_passes
  ADD COLUMN IF NOT EXISTS purchase_bill_needs_review BOOLEAN,
  ADD COLUMN IF NOT EXISTS purchase_bill_analysis JSONB;

CREATE INDEX IF NOT EXISTS idx_inward_slip_passes_purchase_bill_needs_review
  ON inward_slip_passes (purchase_bill_needs_review)
  WHERE purchase_bill_needs_review IS TRUE;

COMMENT ON COLUMN inward_slip_passes.purchase_bill_needs_review IS
  'True when last purchase bill OCR flagged needs_review (mismatches or incomplete read).';
COMMENT ON COLUMN inward_slip_passes.purchase_bill_analysis IS
  'JSON snapshot: prefill, extraction, verification, needs_review from last image OCR on upload.';