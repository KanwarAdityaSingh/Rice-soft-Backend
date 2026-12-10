/** IST calendar date used for replenishment ledger filters and display. */
export const REPLENISHMENT_LEDGER_DOCUMENT_DATE_SQL = `
  CASE
    WHEN il.source_type IN ('sales_dispatch', 'godown_transfer') THEN
      COALESCE(
        d_doc.dispatch_date,
        (il.created_at AT TIME ZONE 'Asia/Kolkata')::date
      )
    WHEN il.source_type = 'sale_return' THEN
      COALESCE(
        cn_doc.credit_note_date,
        (il.created_at AT TIME ZONE 'Asia/Kolkata')::date
      )
    ELSE (il.created_at AT TIME ZONE 'Asia/Kolkata')::date
  END
`;

export const REPLENISHMENT_LEDGER_DOCUMENT_JOINS = `
  LEFT JOIN invoice_dispatches d_doc ON d_doc.id = il.source_id
    AND il.source_type IN ('sales_dispatch', 'godown_transfer')
  LEFT JOIN credit_notes cn_doc ON cn_doc.id = il.source_id
    AND il.source_type = 'sale_return'
`;

export type ReplenishmentLedgerDateBasis = 'document' | 'created_at';