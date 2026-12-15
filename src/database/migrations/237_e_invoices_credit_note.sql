-- Link e_invoices to credit notes (CRN / IRN) in addition to invoice dispatches (INV).

ALTER TABLE e_invoices
  ALTER COLUMN invoice_dispatch_id DROP NOT NULL;

ALTER TABLE e_invoices
  ADD COLUMN IF NOT EXISTS credit_note_id UUID REFERENCES credit_notes(id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_e_invoices_credit_note_id
  ON e_invoices(credit_note_id)
  WHERE credit_note_id IS NOT NULL;

ALTER TABLE e_invoices DROP CONSTRAINT IF EXISTS e_invoices_source_xor;
ALTER TABLE e_invoices
  ADD CONSTRAINT e_invoices_source_xor CHECK (
    (
      (invoice_dispatch_id IS NOT NULL AND credit_note_id IS NULL)
      OR (invoice_dispatch_id IS NULL AND credit_note_id IS NOT NULL)
    )
  );

COMMENT ON COLUMN e_invoices.credit_note_id IS 'Posted sales credit note when document_type is CRN';