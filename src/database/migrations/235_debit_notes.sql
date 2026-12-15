-- Debit notes: coupon redemption (auto from distributor redeem) and other (value adjustment).

CREATE TABLE IF NOT EXISTS debit_notes (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    invoice_dispatch_id UUID NOT NULL REFERENCES invoice_dispatches(id) ON DELETE RESTRICT,
    sales_sauda_id UUID NOT NULL REFERENCES sales_saudas(id) ON DELETE RESTRICT,
    debit_note_number VARCHAR(100) NOT NULL UNIQUE,
    debit_note_date DATE,
    financial_year VARCHAR(20) NOT NULL,
    serial_number INTEGER NOT NULL,
    debit_note_type VARCHAR(20) NOT NULL CHECK (debit_note_type IN ('coupon', 'other')),
    status VARCHAR(20) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'posted', 'cancelled')),
    reason TEXT NOT NULL,
    source_type VARCHAR(40),
    source_bulk_payment_reference VARCHAR(64),
    taxable_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
    cgst_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
    sgst_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
    igst_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
    total_debit_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
    posted_at TIMESTAMPTZ,
    posted_by UUID REFERENCES users(id) ON DELETE SET NULL,
    cancelled_at TIMESTAMPTZ,
    cancelled_by UUID REFERENCES users(id) ON DELETE SET NULL,
    cancel_reason TEXT,
    edit_reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    updated_by UUID REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_debit_notes_invoice_dispatch_id ON debit_notes(invoice_dispatch_id);
CREATE INDEX IF NOT EXISTS idx_debit_notes_sales_sauda_id ON debit_notes(sales_sauda_id);
CREATE INDEX IF NOT EXISTS idx_debit_notes_status ON debit_notes(status);
CREATE INDEX IF NOT EXISTS idx_debit_notes_debit_note_date ON debit_notes(debit_note_date);
CREATE UNIQUE INDEX IF NOT EXISTS idx_debit_notes_bulk_invoice
  ON debit_notes(source_bulk_payment_reference, invoice_dispatch_id)
  WHERE source_bulk_payment_reference IS NOT NULL;

COMMENT ON TABLE debit_notes IS 'Sales debit note: A/{ST}/DN/{YY-YY}/{n}; coupon lines from distributor redeem';
COMMENT ON COLUMN debit_notes.source_bulk_payment_reference IS 'Distributor BULK ref when auto-created from coupon redeem';

CREATE TABLE IF NOT EXISTS debit_note_lines (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    debit_note_id UUID NOT NULL REFERENCES debit_notes(id) ON DELETE CASCADE,
    line_kind VARCHAR(20) NOT NULL CHECK (line_kind IN ('coupon', 'goods')),
    description TEXT,
    coupon_id UUID REFERENCES coupons(coupon_id) ON DELETE RESTRICT,
    redemption_id UUID REFERENCES redemptions(redemption_id) ON DELETE RESTRICT,
    serial_number VARCHAR(64),
    code VARCHAR(32),
    invoice_dispatch_line_id UUID REFERENCES invoice_dispatch_lines(id) ON DELETE RESTRICT,
    product_id UUID REFERENCES products(id) ON DELETE RESTRICT,
    product_alias VARCHAR(255),
    brand VARCHAR(255),
    hsn_code VARCHAR(32),
    quantity DECIMAL(12,3),
    rate DECIMAL(14,4),
    gst_percent DECIMAL(8,3),
    taxable_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
    cgst_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
    sgst_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
    igst_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
    final_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_debit_note_lines_debit_note_id ON debit_note_lines(debit_note_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_debit_note_lines_redemption_id
  ON debit_note_lines(redemption_id) WHERE redemption_id IS NOT NULL;

DROP TRIGGER IF EXISTS update_debit_notes_updated_at ON debit_notes;
CREATE TRIGGER update_debit_notes_updated_at
    BEFORE UPDATE ON debit_notes
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();

DROP TRIGGER IF EXISTS update_debit_note_lines_updated_at ON debit_note_lines;
CREATE TRIGGER update_debit_note_lines_updated_at
    BEFORE UPDATE ON debit_note_lines
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();