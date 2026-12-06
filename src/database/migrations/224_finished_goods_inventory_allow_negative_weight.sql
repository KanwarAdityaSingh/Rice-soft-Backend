-- Allow negative total_weight when reversing godown transfers after destination
-- stock was sold or moved (invoice dispatch delete/cancel).

ALTER TABLE finished_goods_inventory
  DROP CONSTRAINT IF EXISTS finished_goods_inventory_total_weight_check;

COMMENT ON COLUMN finished_goods_inventory.total_weight IS
  'Weight in kg; 0 when fully consumed; may be negative after transfer reversal if destination moved stock';
