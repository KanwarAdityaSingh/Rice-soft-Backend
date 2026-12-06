-- One expense line per linked entity (e.g. invoice dispatch); Part B charges nest inside the line.

ALTER TABLE expense_lines
  ADD COLUMN IF NOT EXISTS linked_entity_type VARCHAR(50),
  ADD COLUMN IF NOT EXISTS linked_entity_id UUID,
  ADD COLUMN IF NOT EXISTS transport_charge_breakdown JSONB NOT NULL DEFAULT '[]'::jsonb;

COMMENT ON COLUMN expense_lines.linked_entity_type IS 'Optional source entity type (e.g. invoice_dispatch) for this trip line';
COMMENT ON COLUMN expense_lines.linked_entity_id IS 'Optional source entity id matching entity_links';
COMMENT ON COLUMN expense_lines.transport_charge_breakdown IS
  'Nested Part B charges: [{ charge_kind, label, amount }] — line.amount should equal sum(amount)';

CREATE INDEX IF NOT EXISTS idx_expense_lines_linked_entity
  ON expense_lines (linked_entity_type, linked_entity_id)
  WHERE linked_entity_id IS NOT NULL;
