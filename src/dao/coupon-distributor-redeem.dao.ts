import { PoolClient } from 'pg';
import { db } from '../database/connection';
import { Coupon } from '../models/coupon.model';
import { getIndiaCalendarParts, formatDistributorBulkPaymentReference } from '../utils/coupon.helpers';

export type DistributorRedeemInvoiceRow = {
  invoice_dispatch_id: string;
  serial_number: number | null;
  internal_invoice_number: string;
  dispatch_date: string | null;
  party_name: string;
  godown_id: string;
  redeemable_coupon_count: number;
};

export type DistributorRedeemPartyRow = {
  sales_party_id: string;
  party_name: string;
  redeemable_coupon_count: number;
  invoice_count: number;
};

export type DistributorRedeemableCouponRow = Coupon & {
  invoice_dispatch_id: string;
  internal_invoice_number: string;
  dispatch_date: string | null;
  sales_party_id: string;
  batch_code: string;
  batch_name: string | null;
};

export type DistributorPartySerialBoundsRow = {
  coupon_batch_id: string;
  batch_code: string;
  batch_name: string | null;
  min_serial: string;
  max_serial: string;
  redeemable_count: number;
};

export type DistributorSettlementRow = {
  bulk_payment_reference: string;
  invoice_dispatch_id: string | null;
  party_name: string | null;
  internal_invoice_number: string | null;
  /** Invoice dispatch date (YYYY-MM-DD) when tied to a single invoice row */
  dispatch_date: string | null;
  paid_at: Date;
  coupon_count: number;
  total_amount_paise: number;
};

/** Active invoice allotment link for allotted coupons */
export const INVOICE_ALLOTTED_COUPON_FROM = `
  FROM coupons c
  INNER JOIN coupon_allotment_line_coupons lc
    ON lc.coupon_id = c.coupon_id AND lc.unlinked_at IS NULL
  INNER JOIN coupon_allotment_lines l
    ON l.id = lc.coupon_allotment_line_id AND l.status = 'active'
  INNER JOIN coupon_allotment_headers h
    ON h.id = l.coupon_allotment_header_id AND h.status = 'active'
`;

const DISTRIBUTOR_ELIGIBLE_INVOICE_SQL = `idisp.status = 'confirmed' AND idisp.to_godown_id IS NULL`;

export class CouponDistributorRedeemDAO {
  async listInvoicesWithRedeemableCoupons(filters: {
    search?: string;
    page?: number;
    limit?: number;
  }): Promise<{ rows: DistributorRedeemInvoiceRow[]; total: number }> {
    const page = filters.page ?? 1;
    const limit = Math.min(filters.limit ?? 50, 200);
    const offset = (page - 1) * limit;
    const conditions = [
      `idisp.status = 'confirmed'`,
      `idisp.to_godown_id IS NULL`,
      `redeemable.redeemable_coupon_count > 0`,
    ];
    const values: unknown[] = [];
    let i = 1;

    if (filters.search?.trim()) {
      conditions.push(`(
        idisp.internal_invoice_number ILIKE $${i}
        OR idisp.party_name ILIKE $${i}
        OR idisp.party_gst_number ILIKE $${i}
      )`);
      values.push(`%${filters.search.trim()}%`);
      i++;
    }

    const where = conditions.join(' AND ');
    const countResult = await db.query<{ count: string }>(
      `
      SELECT COUNT(*)::text AS count
      FROM invoice_dispatches idisp
      INNER JOIN LATERAL (
        SELECT COUNT(*)::int AS redeemable_coupon_count
        ${INVOICE_ALLOTTED_COUPON_FROM}
        WHERE h.invoice_dispatch_id = idisp.id AND c.status = 'allotted'
      ) redeemable ON TRUE
      WHERE ${where}
      `,
      values
    );
    const total = parseInt(countResult.rows[0]?.count ?? '0', 10);

    values.push(limit, offset);
    const result = await db.query<DistributorRedeemInvoiceRow>(
      `
      SELECT
        idisp.id AS invoice_dispatch_id,
        idisp.serial_number,
        idisp.internal_invoice_number,
        TO_CHAR(idisp.dispatch_date, 'YYYY-MM-DD') AS dispatch_date,
        idisp.party_name,
        idisp.godown_id,
        redeemable.redeemable_coupon_count
      FROM invoice_dispatches idisp
      INNER JOIN LATERAL (
        SELECT COUNT(*)::int AS redeemable_coupon_count
        ${INVOICE_ALLOTTED_COUPON_FROM}
        WHERE h.invoice_dispatch_id = idisp.id AND c.status = 'allotted'
      ) redeemable ON TRUE
      WHERE ${where}
      ORDER BY idisp.serial_number DESC NULLS LAST, idisp.created_at DESC
      LIMIT $${i++} OFFSET $${i}
      `,
      values
    );
    return { rows: result.rows, total };
  }

  async listPartiesWithRedeemableCoupons(filters: {
    search?: string;
    page?: number;
    limit?: number;
  }): Promise<{ rows: DistributorRedeemPartyRow[]; total: number }> {
    const page = filters.page ?? 1;
    const limit = Math.min(filters.limit ?? 50, 200);
    const offset = (page - 1) * limit;
    const conditions = [DISTRIBUTOR_ELIGIBLE_INVOICE_SQL];
    const values: unknown[] = [];
    let i = 1;

    if (filters.search?.trim()) {
      conditions.push(`(
        sp.business_name ILIKE $${i}
        OR sp.phone ILIKE $${i}
        OR EXISTS (
          SELECT 1 FROM invoice_dispatches idisp2
          WHERE idisp2.id = h.invoice_dispatch_id
            AND (idisp2.party_name ILIKE $${i} OR idisp2.party_gst_number ILIKE $${i})
        )
      )`);
      values.push(`%${filters.search.trim()}%`);
      i++;
    }

    const where = conditions.join(' AND ');
    const baseFrom = `
      ${INVOICE_ALLOTTED_COUPON_FROM}
      INNER JOIN invoice_dispatches idisp ON idisp.id = h.invoice_dispatch_id
      INNER JOIN invoice_dispatch_saudas ids ON ids.invoice_dispatch_id = idisp.id
      INNER JOIN sales_saudas ss ON ss.id = ids.sales_sauda_id
      INNER JOIN sales_parties sp ON sp.id = ss.sales_party_id
      WHERE c.status = 'allotted' AND ${where}
    `;

    const countResult = await db.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM (
        SELECT ss.sales_party_id
        ${baseFrom}
        GROUP BY ss.sales_party_id
      ) t`,
      values
    );
    const total = parseInt(countResult.rows[0]?.count ?? '0', 10);

    values.push(limit, offset);
    const result = await db.query<DistributorRedeemPartyRow>(
      `
      SELECT
        ss.sales_party_id,
        MAX(sp.business_name) AS party_name,
        COUNT(DISTINCT c.coupon_id)::int AS redeemable_coupon_count,
        COUNT(DISTINCT h.invoice_dispatch_id)::int AS invoice_count
      ${baseFrom}
      GROUP BY ss.sales_party_id
      ORDER BY MAX(sp.business_name) ASC
      LIMIT $${i++} OFFSET $${i}
      `,
      values
    );
    return { rows: result.rows, total };
  }

  async listRedeemableCouponsForParty(
    salesPartyId: string,
    client?: PoolClient,
    forUpdate?: boolean
  ): Promise<DistributorRedeemableCouponRow[]> {
    const lock = forUpdate ? ' FOR UPDATE OF c' : '';
    /** DISTINCT ON lives in a subquery; FOR UPDATE applies on outer coupons row (PG forbids both in one SELECT). */
    const sql = `
      SELECT
        c.*,
        d.invoice_dispatch_id,
        d.internal_invoice_number,
        d.dispatch_date,
        d.sales_party_id,
        d.batch_code,
        d.batch_name
      FROM (
        SELECT DISTINCT ON (c.coupon_id)
          c.coupon_id,
          h.invoice_dispatch_id,
          idisp.internal_invoice_number,
          TO_CHAR(idisp.dispatch_date, 'YYYY-MM-DD') AS dispatch_date,
          ss.sales_party_id,
          cb.batch_code,
          cb.description AS batch_name
        ${INVOICE_ALLOTTED_COUPON_FROM}
        INNER JOIN invoice_dispatches idisp ON idisp.id = h.invoice_dispatch_id
        INNER JOIN invoice_dispatch_saudas ids ON ids.invoice_dispatch_id = idisp.id
        INNER JOIN sales_saudas ss ON ss.id = ids.sales_sauda_id
        INNER JOIN coupon_batches cb ON cb.coupon_batch_id = c.coupon_batch_id
        WHERE c.status = 'allotted'
          AND ${DISTRIBUTOR_ELIGIBLE_INVOICE_SQL}
          AND ss.sales_party_id = $1
        ORDER BY c.coupon_id, c.coupon_batch_id, c.batch_sequence ASC
      ) d
      INNER JOIN coupons c ON c.coupon_id = d.coupon_id
      ORDER BY c.coupon_batch_id, c.batch_sequence ASC
      ${lock}
    `;
    if (client) {
      const result = await client.query<DistributorRedeemableCouponRow>(sql, [salesPartyId]);
      return result.rows;
    }
    const result = await db.query<DistributorRedeemableCouponRow>(sql, [salesPartyId]);
    return result.rows;
  }

  async listPartySerialBounds(salesPartyId: string): Promise<DistributorPartySerialBoundsRow[]> {
    const result = await db.query<DistributorPartySerialBoundsRow>(
      `
      SELECT
        cb.coupon_batch_id,
        cb.batch_code,
        cb.description AS batch_name,
        MIN(c.serial_number) AS min_serial,
        MAX(c.serial_number) AS max_serial,
        COUNT(*)::int AS redeemable_count
      ${INVOICE_ALLOTTED_COUPON_FROM}
      INNER JOIN invoice_dispatches idisp ON idisp.id = h.invoice_dispatch_id
      INNER JOIN invoice_dispatch_saudas ids ON ids.invoice_dispatch_id = idisp.id
      INNER JOIN sales_saudas ss ON ss.id = ids.sales_sauda_id
      INNER JOIN coupon_batches cb ON cb.coupon_batch_id = c.coupon_batch_id
      WHERE c.status = 'allotted'
        AND ${DISTRIBUTOR_ELIGIBLE_INVOICE_SQL}
        AND ss.sales_party_id = $1
      GROUP BY cb.coupon_batch_id, cb.batch_code, cb.description
      ORDER BY cb.batch_code ASC
      `,
      [salesPartyId]
    );
    return result.rows;
  }

  async listRedeemableCouponsForInvoice(
    invoiceDispatchId: string,
    client?: PoolClient,
    forUpdate?: boolean
  ): Promise<Coupon[]> {
    const lock = forUpdate ? ' FOR UPDATE OF c' : '';
    const sql = `
      SELECT c.*
      ${INVOICE_ALLOTTED_COUPON_FROM}
      WHERE h.invoice_dispatch_id = $1 AND c.status = 'allotted'
      ORDER BY c.coupon_batch_id, c.batch_sequence ASC
      ${lock}
    `;
    if (client) {
      const result = await client.query<Coupon>(sql, [invoiceDispatchId]);
      return result.rows;
    }
    const result = await db.query<Coupon>(sql, [invoiceDispatchId]);
    return result.rows;
  }

  async findIdempotencyResult(
    key: string,
    client?: PoolClient
  ): Promise<{ bulk_payment_reference: string; result: Record<string, unknown> } | null> {
    const sql = `
      SELECT bulk_payment_reference, result
      FROM coupon_distributor_redeem_idempotency
      WHERE idempotency_key = $1
    `;
    const result = client
      ? await client.query<{ bulk_payment_reference: string; result: Record<string, unknown> }>(
          sql,
          [key]
        )
      : await db.query<{ bulk_payment_reference: string; result: Record<string, unknown> }>(
          sql,
          [key]
        );
    return result.rows[0] ?? null;
  }

  async insertIdempotency(
    data: {
      idempotency_key: string;
      bulk_payment_reference: string;
      result: Record<string, unknown>;
      created_by?: string | null;
    },
    client: PoolClient
  ): Promise<void> {
    await client.query(
      `INSERT INTO coupon_distributor_redeem_idempotency (
        idempotency_key, bulk_payment_reference, result, created_by
      ) VALUES ($1, $2, $3::jsonb, $4)`,
      [
        data.idempotency_key,
        data.bulk_payment_reference,
        JSON.stringify(data.result),
        data.created_by ?? null,
      ]
    );
  }

  async allocateBulkPaymentReference(client: PoolClient): Promise<string> {
    const { seriesDate } = getIndiaCalendarParts();
    const result = await client.query<{ last_seq: number }>(
      `INSERT INTO coupon_distributor_redeem_daily_seq (redeem_date, last_seq)
       VALUES ($1::date, 1)
       ON CONFLICT (redeem_date) DO UPDATE
         SET last_seq = coupon_distributor_redeem_daily_seq.last_seq + 1
       RETURNING last_seq`,
      [seriesDate]
    );
    const seq = result.rows[0]?.last_seq;
    if (!seq || seq < 1) {
      throw new Error('Failed to allocate distributor bulk payment reference');
    }
    return formatDistributorBulkPaymentReference(seriesDate, seq);
  }

  async listSettlements(filters: {
    search?: string;
    fromDate?: string;
    toDate?: string;
    page?: number;
    limit?: number;
  }): Promise<{ rows: DistributorSettlementRow[]; total: number }> {
    const page = filters.page ?? 1;
    const limit = Math.min(filters.limit ?? 50, 200);
    const offset = (page - 1) * limit;
    const conditions = [`r.redemption_channel = 'distributor'`, `r.payout_status = 'paid'`];
    const values: unknown[] = [];
    let i = 1;

    if (filters.search?.trim()) {
      conditions.push(`(
        r.payment_reference ILIKE $${i}
        OR r.party_name_snapshot ILIKE $${i}
        OR idisp.internal_invoice_number ILIKE $${i}
      )`);
      values.push(`%${filters.search.trim()}%`);
      i++;
    }
    if (filters.fromDate) {
      conditions.push(`r.paid_at >= $${i++}::date`);
      values.push(filters.fromDate);
    }
    if (filters.toDate) {
      conditions.push(`r.paid_at < ($${i++}::date + INTERVAL '1 day')`);
      values.push(filters.toDate);
    }

    const where = conditions.join(' AND ');
    const countResult = await db.query<{ count: string }>(
      `
      SELECT COUNT(*)::text AS count FROM (
        SELECT 1
        FROM redemptions r
        LEFT JOIN invoice_dispatches idisp ON idisp.id = r.invoice_dispatch_id
        WHERE ${where}
        GROUP BY r.payment_reference, r.invoice_dispatch_id
      ) t
      `,
      values
    );
    const total = parseInt(countResult.rows[0]?.count ?? '0', 10);

    values.push(limit, offset);
    const result = await db.query<DistributorSettlementRow>(
      `
      SELECT
        r.payment_reference AS bulk_payment_reference,
        r.invoice_dispatch_id,
        MAX(r.party_name_snapshot) AS party_name,
        MAX(idisp.internal_invoice_number) AS internal_invoice_number,
        TO_CHAR(MAX(idisp.dispatch_date), 'YYYY-MM-DD') AS dispatch_date,
        MIN(r.paid_at) AS paid_at,
        COUNT(*)::int AS coupon_count,
        COALESCE(SUM(r.total_amount_paise), 0)::bigint AS total_amount_paise
      FROM redemptions r
      LEFT JOIN invoice_dispatches idisp ON idisp.id = r.invoice_dispatch_id
      WHERE ${where}
      GROUP BY r.payment_reference, r.invoice_dispatch_id
      ORDER BY MIN(r.paid_at) DESC
      LIMIT $${i++} OFFSET $${i}
      `,
      values
    );
    return {
      rows: result.rows.map((row) => ({
        ...row,
        total_amount_paise: Number(row.total_amount_paise),
      })),
      total,
    };
  }

  async findSettlementsByBulkReference(bulkPaymentReference: string): Promise<{
    settlement: DistributorSettlementRow | null;
    by_invoice: DistributorSettlementRow[];
    lines: Array<{
      redemption_id: string;
      public_ref: string;
      code: string;
      serial_number: string;
      total_amount_paise: number;
      paid_at: Date;
      created_at: Date;
      invoice_dispatch_id: string | null;
      internal_invoice_number: string | null;
      dispatch_date: string | null;
    }>;
  }> {
    const header = await db.query<DistributorSettlementRow>(
      `
      SELECT
        r.payment_reference AS bulk_payment_reference,
        r.invoice_dispatch_id,
        MAX(r.party_name_snapshot) AS party_name,
        MAX(idisp.internal_invoice_number) AS internal_invoice_number,
        TO_CHAR(MAX(idisp.dispatch_date), 'YYYY-MM-DD') AS dispatch_date,
        MIN(r.paid_at) AS paid_at,
        COUNT(*)::int AS coupon_count,
        COALESCE(SUM(r.total_amount_paise), 0)::bigint AS total_amount_paise
      FROM redemptions r
      LEFT JOIN invoice_dispatches idisp ON idisp.id = r.invoice_dispatch_id
      WHERE r.redemption_channel = 'distributor'
        AND r.payment_reference = $1
      GROUP BY r.payment_reference, r.invoice_dispatch_id
      ORDER BY MAX(idisp.internal_invoice_number) NULLS LAST
      `,
      [bulkPaymentReference]
    );
    const byInvoice = header.rows.map((row) => ({
      ...row,
      total_amount_paise: Number(row.total_amount_paise),
    }));
    const settlement =
      byInvoice.length === 0
        ? null
        : {
            bulk_payment_reference: bulkPaymentReference,
            invoice_dispatch_id: byInvoice.length === 1 ? byInvoice[0].invoice_dispatch_id : null,
            party_name: byInvoice[0]?.party_name ?? null,
            internal_invoice_number:
              byInvoice.length === 1 ? byInvoice[0].internal_invoice_number : null,
            dispatch_date: byInvoice.length === 1 ? byInvoice[0].dispatch_date : null,
            paid_at: byInvoice.reduce(
              (min, row) => (row.paid_at < min ? row.paid_at : min),
              byInvoice[0].paid_at
            ),
            coupon_count: byInvoice.reduce((s, row) => s + row.coupon_count, 0),
            total_amount_paise: byInvoice.reduce((s, row) => s + row.total_amount_paise, 0),
          };

    const lines = await db.query<{
      redemption_id: string;
      public_ref: string;
      code: string;
      serial_number: string;
      total_amount_paise: number;
      paid_at: Date;
      created_at: Date;
      invoice_dispatch_id: string | null;
      internal_invoice_number: string | null;
      dispatch_date: string | null;
    }>(
      `
      SELECT
        r.redemption_id,
        r.public_ref,
        r.code,
        c.serial_number,
        r.total_amount_paise,
        r.paid_at,
        r.created_at,
        r.invoice_dispatch_id,
        idisp.internal_invoice_number,
        TO_CHAR(idisp.dispatch_date, 'YYYY-MM-DD') AS dispatch_date
      FROM redemptions r
      JOIN coupons c ON c.coupon_id = r.coupon_id
      LEFT JOIN invoice_dispatches idisp ON idisp.id = r.invoice_dispatch_id
      WHERE r.redemption_channel = 'distributor' AND r.payment_reference = $1
      ORDER BY c.coupon_batch_id, c.batch_sequence ASC
      `,
      [bulkPaymentReference]
    );

    return {
      settlement,
      by_invoice: byInvoice,
      lines: lines.rows.map((row) => ({
        ...row,
        total_amount_paise: Number(row.total_amount_paise),
      })),
    };
  }
}

export const couponDistributorRedeemDAO = new CouponDistributorRedeemDAO();