import { db } from '../../database/connection';
import { monthBoundsIst } from './gstr1.dispatch-query';

export interface Gstr1CreditNoteRow {
  id: string;
  status: 'posted' | 'cancelled' | 'draft';
  credit_note_number: string;
  credit_note_date: string | null;
  invoice_dispatch_id: string;
  internal_invoice_number: string;
  is_godown_transfer: boolean;
}

/** Posted + cancelled credit notes dated in the return month (seller godown GSTIN). */
export async function findCreditNotesForGstr1(
  sellerGstin: string,
  calendarMonth: string
): Promise<Gstr1CreditNoteRow[]> {
  const gstin = sellerGstin.trim().toUpperCase();
  const { start, end } = monthBoundsIst(calendarMonth);

  const result = await db.query<Gstr1CreditNoteRow>(
    `SELECT
       cn.id,
       cn.status,
       cn.credit_note_number,
       TO_CHAR(cn.credit_note_date, 'YYYY-MM-DD') AS credit_note_date,
       cn.invoice_dispatch_id,
       d.internal_invoice_number,
       (d.to_godown_id IS NOT NULL) AS is_godown_transfer
     FROM credit_notes cn
     INNER JOIN invoice_dispatches d ON d.id = cn.invoice_dispatch_id
     INNER JOIN godowns g ON g.id = d.godown_id
     WHERE UPPER(TRIM(g.gst_number)) = $1
       AND cn.credit_note_number IS NOT NULL
       AND TRIM(cn.credit_note_number) <> ''
       AND cn.status IN ('posted', 'cancelled')
       AND cn.credit_note_date BETWEEN $2::date AND $3::date
     ORDER BY cn.credit_note_number ASC`,
    [gstin, start, end]
  );

  return result.rows;
}