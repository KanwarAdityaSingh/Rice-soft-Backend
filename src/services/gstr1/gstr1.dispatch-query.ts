import { db } from '../../database/connection';
import type { Gstr1DispatchRow } from './gstr1.types';

export function monthBoundsIst(calendarMonth: string): { start: string; end: string } {
  const [y, m] = calendarMonth.split('-').map((x) => parseInt(x, 10));
  if (!y || !m || m < 1 || m > 12) {
    throw new Error(`Invalid calendar month: ${calendarMonth}`);
  }
  const start = `${y}-${String(m).padStart(2, '0')}-01`;
  const lastDay = new Date(y, m, 0).getDate();
  const end = `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  return { start, end };
}

export function calendarMonthToReturnMeta(calendarMonth: string): {
  returnMonth: string;
  returnYearFy: string;
} {
  const [yStr, mStr] = calendarMonth.split('-');
  const y = parseInt(yStr!, 10);
  const m = parseInt(mStr!, 10);
  const fyStartYear = m >= 4 ? y : y - 1;
  const fyEndYear = (fyStartYear + 1) % 100;
  return {
    returnMonth: String(m).padStart(2, '0'),
    returnYearFy: `${fyStartYear}-${String(fyEndYear).padStart(2, '0')}`,
  };
}

export async function findDispatchesForGstr1(
  sellerGstin: string,
  calendarMonth: string
): Promise<Gstr1DispatchRow[]> {
  const gstin = sellerGstin.trim().toUpperCase();
  const { start, end } = monthBoundsIst(calendarMonth);

  const result = await db.query<Gstr1DispatchRow>(
    `     SELECT
       d.id,
       d.status,
       d.internal_invoice_number,
       TO_CHAR(
         COALESCE(d.dispatch_date, (d.created_at AT TIME ZONE 'Asia/Kolkata')::date),
         'YYYY-MM-DD'
       ) AS dispatch_date,
       (d.to_godown_id IS NOT NULL) AS is_godown_transfer
     FROM invoice_dispatches d
     INNER JOIN godowns g ON g.id = d.godown_id
     WHERE UPPER(TRIM(g.gst_number)) = $1
       AND d.internal_invoice_number IS NOT NULL
       AND TRIM(d.internal_invoice_number) <> ''
       AND d.status IN ('confirmed', 'cancelled')
       AND COALESCE(d.dispatch_date, (d.created_at AT TIME ZONE 'Asia/Kolkata')::date)
           BETWEEN $2::date AND $3::date
     ORDER BY d.internal_invoice_number ASC`,
    [gstin, start, end]
  );

  return result.rows;
}

export async function listSellerGstins(): Promise<string[]> {
  const result = await db.query<{ gstin: string }>(
    `SELECT DISTINCT UPPER(TRIM(gst_number)) AS gstin
     FROM godowns
     WHERE gst_number IS NOT NULL AND TRIM(gst_number) <> ''
     ORDER BY gstin`
  );
  return result.rows.map((r) => r.gstin);
}