-- Lots should carry inward_slip_passes.date (business date on the slip), not passes.created_at.

COMMENT ON COLUMN inward_slip_lots.inward_slip_pass_created_at IS
  'Business date of the linked inward slip pass (inward_slip_passes.date), stored as UTC midnight for that calendar day; set when lot is auto-created from kaanta.';

UPDATE inward_slip_lots l
SET inward_slip_pass_created_at = (isp.date::timestamp AT TIME ZONE 'UTC')
FROM kaantas k
JOIN inward_slip_passes isp ON isp.id = k.inward_slip_pass_id
WHERE l.sauda_id = k.sauda_id
  AND l.godown_id = k.godown_id
  AND l.lot_number = 'LOT-' || k.kaanta_id;
