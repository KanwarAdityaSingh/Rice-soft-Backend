-- Distributor (invoice-scoped) coupon redeem vs consumer public redeem

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'redemption_channel') THEN
    CREATE TYPE redemption_channel AS ENUM ('consumer', 'distributor');
  END IF;
END$$;

ALTER TABLE redemptions
  ADD COLUMN IF NOT EXISTS redemption_channel redemption_channel NOT NULL DEFAULT 'consumer',
  ADD COLUMN IF NOT EXISTS invoice_dispatch_id UUID REFERENCES invoice_dispatches(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS party_name_snapshot VARCHAR(255);

ALTER TABLE redemptions
  ALTER COLUMN redeemer_id DROP NOT NULL;

UPDATE redemptions SET redemption_channel = 'consumer' WHERE redemption_channel IS NULL;

CREATE INDEX IF NOT EXISTS idx_redemptions_channel ON redemptions(redemption_channel);
CREATE INDEX IF NOT EXISTS idx_redemptions_invoice_dispatch ON redemptions(invoice_dispatch_id)
  WHERE invoice_dispatch_id IS NOT NULL;

COMMENT ON COLUMN redemptions.redemption_channel IS 'consumer = public OTP redeem; distributor = admin invoice settle';
COMMENT ON COLUMN redemptions.invoice_dispatch_id IS 'Set for distributor channel — coupons allotted on this sales invoice';
COMMENT ON COLUMN redemptions.party_name_snapshot IS 'invoice_dispatches.party_name at distributor redeem time';

CREATE TABLE IF NOT EXISTS coupon_distributor_redeem_daily_seq (
  redeem_date DATE PRIMARY KEY,
  last_seq INT NOT NULL DEFAULT 0 CHECK (last_seq >= 0)
);

CREATE TABLE IF NOT EXISTS coupon_distributor_redeem_idempotency (
  coupon_distributor_redeem_idempotency_id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  idempotency_key VARCHAR(64) NOT NULL,
  bulk_payment_reference VARCHAR(64) NOT NULL,
  result JSONB NOT NULL,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT coupon_distributor_redeem_idempotency_key_unique UNIQUE (idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_coupon_distributor_redeem_idempotency_ref
  ON coupon_distributor_redeem_idempotency (bulk_payment_reference);