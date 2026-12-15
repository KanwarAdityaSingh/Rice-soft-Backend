import { PoolClient } from 'pg';
import { db } from '../database/connection';
import {
  CreateDebitNoteHeaderDTO,
  DebitNote,
  DebitNoteListFilters,
  DebitNoteListRow,
  UpdateDebitNoteHeaderDTO,
} from '../models/debit-note.model';
import { buildNormalizedSearchClause } from '../utils/search';
function formatDate(date: Date | string | null | undefined): string | null {
  if (!date) return null;
  if (typeof date === 'string') return date.slice(0, 10);
  return date.toISOString().split('T')[0];
}

const DEBIT_NOTE_SELECT = `
  dn.id, dn.invoice_dispatch_id, dn.sales_sauda_id, dn.debit_note_number,
  TO_CHAR(dn.debit_note_date, 'YYYY-MM-DD') as debit_note_date, dn.financial_year,
  dn.serial_number, dn.debit_note_type, dn.status, dn.reason,
  dn.source_type, dn.source_bulk_payment_reference,
  dn.taxable_amount, dn.cgst_amount, dn.sgst_amount, dn.igst_amount, dn.total_debit_amount,
  dn.posted_at, dn.posted_by, dn.cancelled_at, dn.cancelled_by, dn.cancel_reason, dn.edit_reason,
  dn.created_at, dn.updated_at, dn.created_by, dn.updated_by
`;

const LIST_FROM = `
  FROM debit_notes dn
  JOIN invoice_dispatches d ON d.id = dn.invoice_dispatch_id
  LEFT JOIN sales_saudas ss ON ss.id = dn.sales_sauda_id
  LEFT JOIN sales_parties sp ON sp.id = ss.sales_party_id
`;

export class DebitNoteDAO {
  async findByBulkReferenceAndInvoice(
    bulkPaymentReference: string,
    invoiceDispatchId: string,
    client?: PoolClient
  ): Promise<DebitNote | null> {
    const query = `
      SELECT ${DEBIT_NOTE_SELECT} FROM debit_notes dn
      WHERE dn.source_bulk_payment_reference = $1 AND dn.invoice_dispatch_id = $2
    `;
    const result = client
      ? await client.query<DebitNote>(query, [bulkPaymentReference, invoiceDispatchId])
      : await db.query<DebitNote>(query, [bulkPaymentReference, invoiceDispatchId]);
    return result.rows[0] || null;
  }

  async findAll(filters: DebitNoteListFilters): Promise<{ rows: DebitNoteListRow[]; total: number }> {
    let where = ` WHERE 1=1`;
    const params: unknown[] = [];
    let n = 1;

    if (filters.invoiceDispatchId) {
      where += ` AND dn.invoice_dispatch_id = $${n++}`;
      params.push(filters.invoiceDispatchId);
    }
    if (filters.status) {
      where += ` AND dn.status = $${n++}`;
      params.push(filters.status);
    }
    if (filters.debitNoteType) {
      where += ` AND dn.debit_note_type = $${n++}`;
      params.push(filters.debitNoteType);
    }
    if (filters.financialYear) {
      where += ` AND dn.financial_year = $${n++}`;
      params.push(filters.financialYear);
    }
    if (filters.partyId) {
      where += ` AND ss.sales_party_id = $${n++}`;
      params.push(filters.partyId);
    }
    if (filters.dateFrom) {
      where += ` AND dn.debit_note_date >= $${n++}::date`;
      params.push(filters.dateFrom);
    }
    if (filters.dateTo) {
      where += ` AND dn.debit_note_date <= $${n++}::date`;
      params.push(filters.dateTo);
    }

    const searchClause = buildNormalizedSearchClause(
      [
        'dn.debit_note_number',
        'd.internal_invoice_number',
        'd.party_name',
        'sp.phone',
        'sp.business_name',
      ],
      filters.search,
      n
    );
    where += searchClause.sql;
    params.push(...searchClause.params);
    n = searchClause.nextParamIndex;

    const countResult = await db.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count ${LIST_FROM}${where}`,
      params
    );
    const total = parseInt(countResult.rows[0]?.count ?? '0', 10);

    const sortCol =
      filters.sortBy === 'debit_note_date'
        ? 'dn.debit_note_date'
        : filters.sortBy === 'debit_note_number'
          ? 'dn.debit_note_number'
          : 'dn.created_at';
    const sortDir = filters.sortDir === 'asc' ? 'ASC' : 'DESC';
    const limit = filters.pagination?.limit ?? 50;
    const offset = filters.pagination?.offset ?? 0;

    const result = await db.query<DebitNoteListRow>(
      `SELECT ${DEBIT_NOTE_SELECT},
        d.internal_invoice_number AS invoice_number,
        TO_CHAR(d.dispatch_date, 'YYYY-MM-DD') AS invoice_date,
        d.party_name,
        sp.phone AS party_phone
       ${LIST_FROM}
       ${where}
       ORDER BY ${sortCol} ${sortDir} NULLS LAST, dn.created_at DESC
       LIMIT $${n++} OFFSET $${n}`,
      [...params, limit, offset]
    );
    return { rows: result.rows, total };
  }

  async findById(id: string, client?: PoolClient): Promise<DebitNote | null> {
    const query = `SELECT ${DEBIT_NOTE_SELECT} FROM debit_notes dn WHERE dn.id = $1`;
    const result = client
      ? await client.query<DebitNote>(query, [id])
      : await db.query<DebitNote>(query, [id]);
    return result.rows[0] || null;
  }

  async create(data: CreateDebitNoteHeaderDTO, client?: PoolClient): Promise<DebitNote> {
    const query = `
      INSERT INTO debit_notes (
        invoice_dispatch_id, sales_sauda_id, debit_note_number, debit_note_date,
        financial_year, serial_number, debit_note_type, status, reason,
        source_type, source_bulk_payment_reference,
        taxable_amount, cgst_amount, sgst_amount, igst_amount, total_debit_amount,
        created_by
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, 'draft', $8, $9, $10, $11, $12, $13, $14, $15, $16)
      RETURNING id
    `;
    const values = [
      data.invoice_dispatch_id,
      data.sales_sauda_id,
      data.debit_note_number,
      formatDate(data.debit_note_date),
      data.financial_year,
      data.serial_number,
      data.debit_note_type,
      data.reason,
      data.source_type ?? null,
      data.source_bulk_payment_reference ?? null,
      data.taxable_amount,
      data.cgst_amount,
      data.sgst_amount,
      data.igst_amount,
      data.total_debit_amount,
      data.created_by ?? null,
    ];
    const inserted = client
      ? await client.query<{ id: string }>(query, values)
      : await db.query<{ id: string }>(query, values);
    const created = await this.findById(inserted.rows[0].id, client);
    if (!created) throw new Error('Failed to load debit note after create');
    return created;
  }

  async updateHeader(
    id: string,
    data: UpdateDebitNoteHeaderDTO,
    client?: PoolClient
  ): Promise<DebitNote | null> {
    const fields: string[] = [];
    const values: unknown[] = [];
    let n = 1;
    const set = (col: string, value: unknown) => {
      fields.push(`${col} = $${n++}`);
      values.push(value);
    };

    if (data.debit_note_date !== undefined) set('debit_note_date', formatDate(data.debit_note_date));
    if (data.financial_year !== undefined) set('financial_year', data.financial_year);
    if (data.debit_note_type !== undefined) set('debit_note_type', data.debit_note_type);
    if (data.reason !== undefined) set('reason', data.reason);
    if (data.taxable_amount !== undefined) set('taxable_amount', data.taxable_amount);
    if (data.cgst_amount !== undefined) set('cgst_amount', data.cgst_amount);
    if (data.sgst_amount !== undefined) set('sgst_amount', data.sgst_amount);
    if (data.igst_amount !== undefined) set('igst_amount', data.igst_amount);
    if (data.total_debit_amount !== undefined) set('total_debit_amount', data.total_debit_amount);
    if (data.edit_reason !== undefined) set('edit_reason', data.edit_reason);
    if (data.updated_by !== undefined) set('updated_by', data.updated_by ?? null);

    if (fields.length === 0) return this.findById(id, client);

    values.push(id);
    const query = `
      UPDATE debit_notes SET ${fields.join(', ')}, updated_at = CURRENT_TIMESTAMP
      WHERE id = $${n}
      RETURNING id
    `;
    if (client) await client.query(query, values);
    else await db.query(query, values);
    return this.findById(id, client);
  }

  async markPosted(id: string, userId: string | undefined, client: PoolClient): Promise<void> {
    await client.query(
      `
      UPDATE debit_notes
      SET status = 'posted', posted_at = CURRENT_TIMESTAMP, posted_by = $2, updated_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND status = 'draft'
      `,
      [id, userId ?? null]
    );
  }

  async markCancelled(
    id: string,
    userId: string | undefined,
    reason: string,
    client?: PoolClient
  ): Promise<void> {
    const query = `
      UPDATE debit_notes
      SET status = 'cancelled', cancelled_at = CURRENT_TIMESTAMP, cancelled_by = $2,
          cancel_reason = $3, updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `;
    if (client) await client.query(query, [id, userId ?? null, reason]);
    else await db.query(query, [id, userId ?? null, reason]);
  }
}

export const debitNoteDAO = new DebitNoteDAO();