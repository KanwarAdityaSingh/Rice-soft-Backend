-- Salesman resignation: date + optional reason; inactive master retained for commission history.

ALTER TABLE salesmen
  ADD COLUMN IF NOT EXISTS date_of_resignation DATE,
  ADD COLUMN IF NOT EXISTS resignation_reason TEXT;

COMMENT ON COLUMN salesmen.date_of_resignation IS
  'Last employment end date; NULL while active. Set via resign flow (not casual is_active toggle).';
COMMENT ON COLUMN salesmen.resignation_reason IS
  'Optional note captured when marking salesman resigned.';

CREATE INDEX IF NOT EXISTS idx_salesmen_date_of_resignation
  ON salesmen (date_of_resignation)
  WHERE date_of_resignation IS NOT NULL;