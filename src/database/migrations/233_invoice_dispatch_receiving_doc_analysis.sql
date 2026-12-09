-- OCR + verification snapshot when a receiving document (BoS copy) is uploaded.

ALTER TABLE invoice_dispatches
  ADD COLUMN IF NOT EXISTS receiving_doc_match_score NUMERIC(5, 2),
  ADD COLUMN IF NOT EXISTS receiving_doc_analysis JSONB;

COMMENT ON COLUMN invoice_dispatches.receiving_doc_match_score IS
  'Overall 0–100 match score between receiving-doc OCR and system Bill of Supply (last upload).';
COMMENT ON COLUMN invoice_dispatches.receiving_doc_analysis IS
  'JSON: extraction, expected BoS snapshot, verification fields, match_score, analyzed_at.';