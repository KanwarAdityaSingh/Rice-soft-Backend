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

export type DistributorSettlementRow = {
  bulk_payment_reference: string;
  invoice_dispatch_id: string;
  party_name: string | null;
  internal_invoice_number: string | null;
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
    lines: Array<{
      redemption_id: string;
      public_ref: string;
      code: string;
      serial_number: string;
      total_amount_paise: number;
      created_at: Date;
    }>;
  }> {
    const header = await db.query<DistributorSettlementRow>(
      `
      SELECT
        r.payment_reference AS bulk_payment_reference,
        r.invoice_dispatch_id,
        MAX(r.party_name_snapshot) AS party_name,
        MAX(idisp.internal_invoice_number) AS internal_invoice_number,
        MIN(r.paid_at) AS paid_at,
        COUNT(*)::int AS coupon_count,
        COALESCE(SUM(r.total_amount_paise), 0)::bigint AS total_amount_paise
      FROM redemptions r
      LEFT JOIN invoice_dispatches idisp ON idisp.id = r.invoice_dispatch_id
      WHERE r.redemption_channel = 'distributor'
        AND r.payment_reference = $1
      GROUP BY r.payment_reference, r.invoice_dispatch_id
      `,
      [bulkPaymentReference]
    );
    const settlement = header.rows[0]
      ? {
          ...header.rows[0],
          total_amount_paise: Number(header.rows[0].total_amount_paise),
        }
      : null;

    const lines = await db.query<{
      redemption_id: string;
      public_ref: string;
      code: string;
      serial_number: string;
      total_amount_paise: number;
      created_at: Date;
    }>(
      `
      SELECT
        r.redemption_id,
        r.public_ref,
        r.code,
        c.serial_number,
        r.total_amount_paise,
        r.created_at
      FROM redemptions r
      JOIN coupons c ON c.coupon_id = r.coupon_id
      WHERE r.redemption_channel = 'distributor' AND r.payment_reference = $1
      ORDER BY c.batch_sequence ASC
      `,
      [bulkPaymentReference]
    );

    return {
      settlement,
      lines: lines.rows.map((r) => ({
        ...r,
        total_amount_paise: Number(r.total_amount_paise),
      })),
    };
  }
}

export const couponDistributorRedeemDAO = new CouponDistributorRedeemDAO();