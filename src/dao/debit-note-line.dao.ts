import { PoolClient } from 'pg';
import { db } from '../database/connection';
import { CreateDebitNoteLineDTO, DebitNoteLine } from '../models/debit-note-line.model';

const LINE_SELECT = `
  id, debit_note_id, line_kind, description, coupon_id, redemption_id, serial_number, code,
  invoice_dispatch_line_id, product_id, product_alias, brand, hsn_code,
  quantity, rate, gst_percent,
  taxable_amount, cgst_amount, sgst_amount, igst_amount, final_amount,
  created_at, updated_at
`;

export class DebitNoteLineDAO {
  async findByDebitNoteId(debitNoteId: string, client?: PoolClient): Promise<DebitNoteLine[]> {
    const query = `
      SELECT ${LINE_SELECT}
      FROM debit_note_lines WHERE debit_note_id = $1
      ORDER BY line_kind, serial_number NULLS LAST, id
    `;
    const result = client
      ? await client.query<DebitNoteLine>(query, [debitNoteId])
      : await db.query<DebitNoteLine>(query, [debitNoteId]);
    return result.rows;
  }

  async deleteByDebitNoteId(debitNoteId: string, client?: PoolClient): Promise<void> {
    const query = `DELETE FROM debit_note_lines WHERE debit_note_id = $1`;
    if (client) await client.query(query, [debitNoteId]);
    else await db.query(query, [debitNoteId]);
  }

  async create(data: CreateDebitNoteLineDTO, client?: PoolClient): Promise<DebitNoteLine> {
    const query = `
      INSERT INTO debit_note_lines (
        debit_note_id, line_kind, description, coupon_id, redemption_id, serial_number, code,
        invoice_dispatch_line_id, product_id, product_alias, brand, hsn_code,
        quantity, rate, gst_percent,
        taxable_amount, cgst_amount, sgst_amount, igst_amount, final_amount
      )
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
      RETURNING ${LINE_SELECT}
    `;
    const values = [
      data.debit_note_id,
      data.line_kind,
      data.description ?? null,
      data.coupon_id ?? null,
      data.redemption_id ?? null,
      data.serial_number ?? null,
      data.code ?? null,
      data.invoice_dispatch_line_id ?? null,
      data.product_id ?? null,
      data.product_alias ?? null,
      data.brand ?? null,
      data.hsn_code ?? null,
      data.quantity ?? null,
      data.rate ?? null,
      data.gst_percent ?? null,
      data.taxable_amount,
      data.cgst_amount,
      data.sgst_amount,
      data.igst_amount,
      data.final_amount,
    ];
    const result = client
      ? await client.query<DebitNoteLine>(query, values)
      : await db.query<DebitNoteLine>(query, values);
    return result.rows[0];
  }
}

export const debitNoteLineDAO = new DebitNoteLineDAO();