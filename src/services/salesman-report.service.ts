import { db } from '../database/connection';
import { QUANTITY_RETURN_SQL_IN } from '../constants/credit-note';
import { salesmanDAO } from '../dao/salesman.dao';
import { salesmanCommissionEntryDAO } from '../dao/salesman-commission-entry.dao';
import { NotFoundError, ValidationError } from '../utils/errors';

export interface MonthlySalespersonReport {
  salesman_id: string;
  salesman_name: string;
  from: string | null;
  to: string | null;
  customer_count: number;
  order_count: number;
  /** Net of confirmed dispatches minus posted credit notes in the same date window. */
  total_bags: number;
  total_quantity: number;
  total_sale_amount: number;
  gross_bags: number;
  gross_quantity: number;
  gross_sale_amount: number;
  credit_bags: number;
  credit_quantity: number;
  credit_amount: number;
  new_customers_added: number;
  by_rice_quality: Array<{
    rice_type: string | null;
    bags: number;
    quantity: number;
    sale_amount: number;
    gross_bags: number;
    gross_quantity: number;
    gross_sale_amount: number;
    credit_bags: number;
    credit_quantity: number;
    credit_amount: number;
  }>;
}

export interface SalesReturnReportRow {
  credit_note_id: string;
  credit_note_number: string;
  return_date: string | null;
  sale_invoice: string | null;
  customer: string | null;
  rice_type: string | null;
  product_id: string;
  bags: number | null;
  quantity: number;
  return_amount: number;
  reason: string | null;
}

export interface OutstandingReportRow {
  salesman_id: string;
  salesman_name: string | null;
  party_name: string;
  invoice_number: string;
  invoice_date: string | null;
  due_date: string | null;
  payment_terms: string | null;
  /** Confirmed invoice line total. */
  invoice_amount: number;
  /** Posted credit notes against this invoice. */
  credit_amount: number;
  /** invoice_amount − credit_amount (payments not tracked yet). */
  outstanding_amount: number;
  ageing_days: number;
  ageing_bucket: string;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function netNonNegative(gross: number, credit: number): number {
  return Math.max(0, round3(gross - credit));
}

function netMoney(gross: number, credit: number): number {
  return Math.max(0, round2(gross - credit));
}

function requireSalesmanId(salesmanId?: string): string {
  if (!salesmanId) throw new ValidationError('salesman_id is required');
  return salesmanId;
}

function ageingBucket(days: number): string {
  if (days <= 0) return 'current';
  if (days <= 30) return '1-30';
  if (days <= 60) return '31-60';
  if (days <= 90) return '61-90';
  return '90+';
}

export class SalesmanReportService {
  async monthly(filters: {
    salesmanId?: string;
    from?: string;
    to?: string;
  }): Promise<MonthlySalespersonReport> {
    const salesmanId = requireSalesmanId(filters.salesmanId);
    const salesman = await salesmanDAO.findById(salesmanId);
    if (!salesman) throw new NotFoundError('Salesman not found');

    const params: unknown[] = [salesmanId];
    let dateFilter = '';
    let i = 2;
    if (filters.from) {
      dateFilter += ` AND COALESCE(d.dispatch_date, d.created_at::date) >= $${i++}::date`;
      params.push(filters.from);
    }
    if (filters.to) {
      dateFilter += ` AND COALESCE(d.dispatch_date, d.created_at::date) <= $${i++}::date`;
      params.push(filters.to);
    }

    const cnParams: unknown[] = [salesmanId];
    let cnDateFilter = '';
    let ci = 2;
    if (filters.from) {
      cnDateFilter += ` AND COALESCE(cn.credit_note_date, cn.created_at::date) >= $${ci++}::date`;
      cnParams.push(filters.from);
    }
    if (filters.to) {
      cnDateFilter += ` AND COALESCE(cn.credit_note_date, cn.created_at::date) <= $${ci++}::date`;
      cnParams.push(filters.to);
    }

    const summary = await db.query<{
      customer_count: string;
      order_count: string;
      total_bags: string;
      total_quantity: string;
      total_sale_amount: string;
    }>(
      `SELECT
         COUNT(DISTINCT ss.sales_party_id)::text AS customer_count,
         COUNT(DISTINCT ss.id)::text AS order_count,
         COALESCE(SUM(dl.packet_count), 0)::text AS total_bags,
         COALESCE(SUM(dl.quantity), 0)::text AS total_quantity,
         COALESCE(SUM(dl.amount), 0)::text AS total_sale_amount
       FROM invoice_dispatches d
       JOIN sales_saudas ss ON ss.id = d.sales_sauda_id
       JOIN invoice_dispatch_lines dl ON dl.invoice_dispatch_id = d.id
       WHERE d.status = 'confirmed'
         AND ss.salesman_id = $1
         AND ss.movement_type = 'sale'
         ${dateFilter}`,
      params
    );

    // Posted CNs in the same calendar window (by credit_note_date).
    // Qty/bags only for quantity-return types; amount for all posted CN types.
    const credits = await db.query<{
      credit_bags: string;
      credit_quantity: string;
      credit_amount: string;
    }>(
      `SELECT
         COALESCE(SUM(
           CASE
             WHEN cn.credit_note_type IN (${QUANTITY_RETURN_SQL_IN})
               AND pkg.holding_capacity IS NOT NULL AND pkg.holding_capacity > 0
             THEN ROUND(
               COALESCE(cnl.quantity_credited, cnl.quantity_returned) / pkg.holding_capacity
             )
             ELSE 0
           END
         ), 0)::text AS credit_bags,
         COALESCE(SUM(
           CASE
             WHEN cn.credit_note_type IN (${QUANTITY_RETURN_SQL_IN})
             THEN COALESCE(cnl.quantity_credited, cnl.quantity_returned)
             ELSE 0
           END
         ), 0)::text AS credit_quantity,
         COALESCE(SUM(cnl.final_amount), 0)::text AS credit_amount
       FROM credit_notes cn
       JOIN sales_saudas ss ON ss.id = cn.sales_sauda_id
       JOIN credit_note_lines cnl ON cnl.credit_note_id = cn.id
       LEFT JOIN invoice_dispatch_lines dl ON dl.id = cnl.invoice_dispatch_line_id
       LEFT JOIN packaging pkg ON pkg.id = dl.packaging_id
       WHERE cn.status = 'posted'
         AND ss.salesman_id = $1
         AND ss.movement_type = 'sale'
         ${cnDateFilter}`,
      cnParams
    );

    const byQualityGross = await db.query<{
      rice_type: string | null;
      bags: string;
      quantity: string;
      sale_amount: string;
    }>(
      `SELECT
         p.rice_type,
         COALESCE(SUM(dl.packet_count), 0)::text AS bags,
         COALESCE(SUM(dl.quantity), 0)::text AS quantity,
         COALESCE(SUM(dl.amount), 0)::text AS sale_amount
       FROM invoice_dispatches d
       JOIN sales_saudas ss ON ss.id = d.sales_sauda_id
       JOIN invoice_dispatch_lines dl ON dl.invoice_dispatch_id = d.id
       JOIN products p ON p.id = dl.product_id
       WHERE d.status = 'confirmed'
         AND ss.salesman_id = $1
         AND ss.movement_type = 'sale'
         ${dateFilter}
       GROUP BY p.rice_type
       ORDER BY p.rice_type NULLS LAST`,
      params
    );

    const byQualityCredit = await db.query<{
      rice_type: string | null;
      bags: string;
      quantity: string;
      credit_amount: string;
    }>(
      `SELECT
         p.rice_type,
         COALESCE(SUM(
           CASE
             WHEN cn.credit_note_type IN (${QUANTITY_RETURN_SQL_IN})
               AND pkg.holding_capacity IS NOT NULL AND pkg.holding_capacity > 0
             THEN ROUND(
               COALESCE(cnl.quantity_credited, cnl.quantity_returned) / pkg.holding_capacity
             )
             ELSE 0
           END
         ), 0)::text AS bags,
         COALESCE(SUM(
           CASE
             WHEN cn.credit_note_type IN (${QUANTITY_RETURN_SQL_IN})
             THEN COALESCE(cnl.quantity_credited, cnl.quantity_returned)
             ELSE 0
           END
         ), 0)::text AS quantity,
         COALESCE(SUM(cnl.final_amount), 0)::text AS credit_amount
       FROM credit_notes cn
       JOIN sales_saudas ss ON ss.id = cn.sales_sauda_id
       JOIN credit_note_lines cnl ON cnl.credit_note_id = cn.id
       LEFT JOIN products p ON p.id = cnl.product_id
       LEFT JOIN invoice_dispatch_lines dl ON dl.id = cnl.invoice_dispatch_line_id
       LEFT JOIN packaging pkg ON pkg.id = dl.packaging_id
       WHERE cn.status = 'posted'
         AND ss.salesman_id = $1
         AND ss.movement_type = 'sale'
         ${cnDateFilter}
       GROUP BY p.rice_type`,
      cnParams
    );

    // New customers: first confirmed sale for this salesman falls in period
    const newCustParams: unknown[] = [salesmanId];
    let newCustFilter = '';
    let j = 2;
    if (filters.from) {
      newCustFilter += ` AND first_sale >= $${j++}::date`;
      newCustParams.push(filters.from);
    }
    if (filters.to) {
      newCustFilter += ` AND first_sale <= $${j++}::date`;
      newCustParams.push(filters.to);
    }

    const newCustomers = await db.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM (
         SELECT
           ss.sales_party_id,
           MIN(COALESCE(d.dispatch_date, d.created_at::date)) AS first_sale
         FROM invoice_dispatches d
         JOIN sales_saudas ss ON ss.id = d.sales_sauda_id
         WHERE d.status = 'confirmed'
           AND ss.salesman_id = $1
           AND ss.movement_type = 'sale'
         GROUP BY ss.sales_party_id
       ) x
       WHERE 1=1 ${newCustFilter}`,
      newCustParams
    );

    const row = summary.rows[0];
    const creditRow = credits.rows[0];
    const grossBags = Number(row?.total_bags ?? 0);
    const grossQty = Number(row?.total_quantity ?? 0);
    const grossAmt = Number(row?.total_sale_amount ?? 0);
    const creditBags = Number(creditRow?.credit_bags ?? 0);
    const creditQty = Number(creditRow?.credit_quantity ?? 0);
    const creditAmt = Number(creditRow?.credit_amount ?? 0);

    const creditByRice = new Map(
      byQualityCredit.rows.map((r) => [
        r.rice_type,
        {
          bags: Number(r.bags),
          quantity: Number(r.quantity),
          credit_amount: Number(r.credit_amount),
        },
      ])
    );
    const riceKeys = new Set<string | null>([
      ...byQualityGross.rows.map((r) => r.rice_type),
      ...byQualityCredit.rows.map((r) => r.rice_type),
    ]);
    const grossByRice = new Map(
      byQualityGross.rows.map((r) => [
        r.rice_type,
        {
          bags: Number(r.bags),
          quantity: Number(r.quantity),
          sale_amount: Number(r.sale_amount),
        },
      ])
    );

    const by_rice_quality = [...riceKeys]
      .sort((a, b) => String(a ?? '').localeCompare(String(b ?? '')))
      .map((rice_type) => {
        const g = grossByRice.get(rice_type) ?? { bags: 0, quantity: 0, sale_amount: 0 };
        const c = creditByRice.get(rice_type) ?? { bags: 0, quantity: 0, credit_amount: 0 };
        return {
          rice_type,
          bags: netNonNegative(g.bags, c.bags),
          quantity: netNonNegative(g.quantity, c.quantity),
          sale_amount: netMoney(g.sale_amount, c.credit_amount),
          gross_bags: g.bags,
          gross_quantity: g.quantity,
          gross_sale_amount: g.sale_amount,
          credit_bags: c.bags,
          credit_quantity: c.quantity,
          credit_amount: c.credit_amount,
        };
      });

    return {
      salesman_id: salesmanId,
      salesman_name: salesman.name,
      from: filters.from ?? null,
      to: filters.to ?? null,
      customer_count: Number(row?.customer_count ?? 0),
      order_count: Number(row?.order_count ?? 0),
      total_bags: netNonNegative(grossBags, creditBags),
      total_quantity: netNonNegative(grossQty, creditQty),
      total_sale_amount: netMoney(grossAmt, creditAmt),
      gross_bags: grossBags,
      gross_quantity: grossQty,
      gross_sale_amount: grossAmt,
      credit_bags: creditBags,
      credit_quantity: creditQty,
      credit_amount: creditAmt,
      new_customers_added: Number(newCustomers.rows[0]?.count ?? 0),
      by_rice_quality,
    };
  }

  /**
   * Drill-down for monthly KPIs. Same filters/grain as monthly summary.
   * view: lines | orders | customers | new_customers
   */
  async monthlyDetails(filters: {
    salesmanId?: string;
    from?: string;
    to?: string;
    view?: 'lines' | 'orders' | 'customers' | 'new_customers';
    riceType?: string;
  }): Promise<{
    salesman_id: string;
    salesman_name: string;
    from: string | null;
    to: string | null;
    view: 'lines' | 'orders' | 'customers' | 'new_customers';
    rice_type: string | null;
    summary: {
      row_count: number;
      total_bags: number;
      total_quantity: number;
      total_sale_amount: number;
      gross_bags: number;
      gross_quantity: number;
      gross_sale_amount: number;
      credit_bags: number;
      credit_quantity: number;
      credit_amount: number;
    };
    rows: unknown[];
  }> {
    const salesmanId = requireSalesmanId(filters.salesmanId);
    const salesman = await salesmanDAO.findById(salesmanId);
    if (!salesman) throw new NotFoundError('Salesman not found');

    const view = filters.view ?? 'lines';
    const riceType = filters.riceType?.trim() || null;

    if (riceType && view !== 'lines') {
      throw new ValidationError('rice_type filter is only supported with view=lines');
    }

    const baseParams: unknown[] = [salesmanId];
    let dateFilter = '';
    let p = 2;
    if (filters.from) {
      dateFilter += ` AND COALESCE(d.dispatch_date, d.created_at::date) >= $${p++}::date`;
      baseParams.push(filters.from);
    }
    if (filters.to) {
      dateFilter += ` AND COALESCE(d.dispatch_date, d.created_at::date) <= $${p++}::date`;
      baseParams.push(filters.to);
    }

    const baseWhere = `
      d.status = 'confirmed'
      AND ss.salesman_id = $1
      AND ss.movement_type = 'sale'
      ${dateFilter}
    `;

    const lineCreditJoin = `
      LEFT JOIN (
        SELECT
          cnl.invoice_dispatch_line_id,
          COALESCE(SUM(
            CASE
              WHEN cn.credit_note_type IN (${QUANTITY_RETURN_SQL_IN})
                AND pkg.holding_capacity IS NOT NULL AND pkg.holding_capacity > 0
              THEN ROUND(
                COALESCE(cnl.quantity_credited, cnl.quantity_returned) / pkg.holding_capacity
              )
              ELSE 0
            END
          ), 0) AS credit_bags,
          COALESCE(SUM(
            CASE
              WHEN cn.credit_note_type IN (${QUANTITY_RETURN_SQL_IN})
              THEN COALESCE(cnl.quantity_credited, cnl.quantity_returned)
              ELSE 0
            END
          ), 0) AS credit_quantity,
          COALESCE(SUM(cnl.final_amount), 0) AS credit_amount
        FROM credit_notes cn
        JOIN credit_note_lines cnl ON cnl.credit_note_id = cn.id
        LEFT JOIN invoice_dispatch_lines idl ON idl.id = cnl.invoice_dispatch_line_id
        LEFT JOIN packaging pkg ON pkg.id = idl.packaging_id
        WHERE cn.status = 'posted'
        GROUP BY cnl.invoice_dispatch_line_id
      ) cn_agg ON cn_agg.invoice_dispatch_line_id = dl.id
    `;

    if (view === 'lines') {
      const params = [...baseParams];
      let riceFilter = '';
      if (riceType) {
        riceFilter = ` AND p.rice_type = $${params.length + 1}`;
        params.push(riceType);
      }

      const result = await db.query<{
        invoice_dispatch_id: string;
        invoice_dispatch_line_id: string;
        invoice_number: string;
        dispatch_date: string | null;
        sales_sauda_id: string;
        order_number: string | null;
        sales_party_id: string;
        party_name: string | null;
        product_id: string;
        product_name: string | null;
        rice_type: string | null;
        packaging_id: string | null;
        bags: string | null;
        quantity: string;
        rate: string;
        sale_amount: string;
        credit_bags: string;
        credit_quantity: string;
        credit_amount: string;
      }>(
        `SELECT
           d.id AS invoice_dispatch_id,
           dl.id AS invoice_dispatch_line_id,
           d.internal_invoice_number AS invoice_number,
           TO_CHAR(COALESCE(d.dispatch_date, d.created_at::date), 'YYYY-MM-DD') AS dispatch_date,
           ss.id AS sales_sauda_id,
           ss.order_number,
           ss.sales_party_id,
           COALESCE(d.party_name, sp.business_name) AS party_name,
           dl.product_id,
           p.name AS product_name,
           p.rice_type,
           dl.packaging_id,
           dl.packet_count::text AS bags,
           dl.quantity::text AS quantity,
           dl.rate::text AS rate,
           dl.amount::text AS sale_amount,
           COALESCE(cn_agg.credit_bags, 0)::text AS credit_bags,
           COALESCE(cn_agg.credit_quantity, 0)::text AS credit_quantity,
           COALESCE(cn_agg.credit_amount, 0)::text AS credit_amount
         FROM invoice_dispatches d
         JOIN sales_saudas ss ON ss.id = d.sales_sauda_id
         JOIN invoice_dispatch_lines dl ON dl.invoice_dispatch_id = d.id
         JOIN products p ON p.id = dl.product_id
         LEFT JOIN sales_parties sp ON sp.id = ss.sales_party_id
         ${lineCreditJoin}
         WHERE ${baseWhere}
           ${riceFilter}
         ORDER BY COALESCE(d.dispatch_date, d.created_at::date) DESC,
                  d.internal_invoice_number,
                  dl.id`,
        params
      );

      const rows = result.rows.map((r) => {
        const gross_bags = r.bags != null ? Number(r.bags) : 0;
        const gross_quantity = Number(r.quantity);
        const gross_sale_amount = Number(r.sale_amount);
        const credit_bags = Number(r.credit_bags);
        const credit_quantity = Number(r.credit_quantity);
        const credit_amount = Number(r.credit_amount);
        return {
          invoice_dispatch_id: r.invoice_dispatch_id,
          invoice_dispatch_line_id: r.invoice_dispatch_line_id,
          invoice_number: r.invoice_number,
          dispatch_date: r.dispatch_date,
          sales_sauda_id: r.sales_sauda_id,
          order_number: r.order_number,
          sales_party_id: r.sales_party_id,
          party_name: r.party_name,
          product_id: r.product_id,
          product_name: r.product_name,
          rice_type: r.rice_type,
          packaging_id: r.packaging_id,
          rate: Number(r.rate),
          gross_bags,
          gross_quantity,
          gross_sale_amount,
          credit_bags,
          credit_quantity,
          credit_amount,
          bags: netNonNegative(gross_bags, credit_bags),
          quantity: netNonNegative(gross_quantity, credit_quantity),
          sale_amount: netMoney(gross_sale_amount, credit_amount),
        };
      });

      const gross_bags = rows.reduce((s, r) => s + r.gross_bags, 0);
      const gross_quantity = rows.reduce((s, r) => s + r.gross_quantity, 0);
      const gross_sale_amount = round2(rows.reduce((s, r) => s + r.gross_sale_amount, 0));
      const credit_bags = rows.reduce((s, r) => s + r.credit_bags, 0);
      const credit_quantity = rows.reduce((s, r) => s + r.credit_quantity, 0);
      const credit_amount = round2(rows.reduce((s, r) => s + r.credit_amount, 0));

      return {
        salesman_id: salesmanId,
        salesman_name: salesman.name,
        from: filters.from ?? null,
        to: filters.to ?? null,
        view,
        rice_type: riceType,
        summary: {
          row_count: rows.length,
          total_bags: netNonNegative(gross_bags, credit_bags),
          total_quantity: netNonNegative(gross_quantity, credit_quantity),
          total_sale_amount: netMoney(gross_sale_amount, credit_amount),
          gross_bags,
          gross_quantity,
          gross_sale_amount,
          credit_bags,
          credit_quantity,
          credit_amount,
        },
        rows,
      };
    }

    if (view === 'orders') {
      const result = await db.query<{
        sales_sauda_id: string;
        order_number: string | null;
        sales_party_id: string;
        party_name: string | null;
        first_dispatch_date: string | null;
        invoice_count: string;
        bags: string;
        quantity: string;
        sale_amount: string;
        credit_bags: string;
        credit_quantity: string;
        credit_amount: string;
      }>(
        `SELECT
           ss.id AS sales_sauda_id,
           ss.order_number,
           ss.sales_party_id,
           COALESCE(MAX(d.party_name), MAX(sp.business_name)) AS party_name,
           TO_CHAR(MIN(COALESCE(d.dispatch_date, d.created_at::date)), 'YYYY-MM-DD') AS first_dispatch_date,
           COUNT(DISTINCT d.id)::text AS invoice_count,
           COALESCE(SUM(dl.packet_count), 0)::text AS bags,
           COALESCE(SUM(dl.quantity), 0)::text AS quantity,
           COALESCE(SUM(dl.amount), 0)::text AS sale_amount,
           COALESCE(SUM(COALESCE(cn_agg.credit_bags, 0)), 0)::text AS credit_bags,
           COALESCE(SUM(COALESCE(cn_agg.credit_quantity, 0)), 0)::text AS credit_quantity,
           COALESCE(SUM(COALESCE(cn_agg.credit_amount, 0)), 0)::text AS credit_amount
         FROM invoice_dispatches d
         JOIN sales_saudas ss ON ss.id = d.sales_sauda_id
         JOIN invoice_dispatch_lines dl ON dl.invoice_dispatch_id = d.id
         LEFT JOIN sales_parties sp ON sp.id = ss.sales_party_id
         ${lineCreditJoin}
         WHERE ${baseWhere}
         GROUP BY ss.id, ss.order_number, ss.sales_party_id
         ORDER BY MIN(COALESCE(d.dispatch_date, d.created_at::date)) DESC,
                  ss.order_number NULLS LAST`,
        baseParams
      );

      const rows = result.rows.map((r) => {
        const gross_bags = Number(r.bags);
        const gross_quantity = Number(r.quantity);
        const gross_sale_amount = Number(r.sale_amount);
        const credit_bags = Number(r.credit_bags);
        const credit_quantity = Number(r.credit_quantity);
        const credit_amount = Number(r.credit_amount);
        return {
          sales_sauda_id: r.sales_sauda_id,
          order_number: r.order_number,
          sales_party_id: r.sales_party_id,
          party_name: r.party_name,
          first_dispatch_date: r.first_dispatch_date,
          invoice_count: Number(r.invoice_count),
          gross_bags,
          gross_quantity,
          gross_sale_amount,
          credit_bags,
          credit_quantity,
          credit_amount,
          bags: netNonNegative(gross_bags, credit_bags),
          quantity: netNonNegative(gross_quantity, credit_quantity),
          sale_amount: netMoney(gross_sale_amount, credit_amount),
        };
      });

      const gross_bags = rows.reduce((s, r) => s + r.gross_bags, 0);
      const gross_quantity = rows.reduce((s, r) => s + r.gross_quantity, 0);
      const gross_sale_amount = round2(rows.reduce((s, r) => s + r.gross_sale_amount, 0));
      const credit_bags = rows.reduce((s, r) => s + r.credit_bags, 0);
      const credit_quantity = rows.reduce((s, r) => s + r.credit_quantity, 0);
      const credit_amount = round2(rows.reduce((s, r) => s + r.credit_amount, 0));

      return {
        salesman_id: salesmanId,
        salesman_name: salesman.name,
        from: filters.from ?? null,
        to: filters.to ?? null,
        view,
        rice_type: null,
        summary: {
          row_count: rows.length,
          total_bags: netNonNegative(gross_bags, credit_bags),
          total_quantity: netNonNegative(gross_quantity, credit_quantity),
          total_sale_amount: netMoney(gross_sale_amount, credit_amount),
          gross_bags,
          gross_quantity,
          gross_sale_amount,
          credit_bags,
          credit_quantity,
          credit_amount,
        },
        rows,
      };
    }

    // customers | new_customers
    const result = await db.query<{
      sales_party_id: string;
      party_name: string | null;
      first_sale_date: string | null;
      last_sale_date: string | null;
      order_count: string;
      invoice_count: string;
      bags: string;
      quantity: string;
      sale_amount: string;
      credit_bags: string;
      credit_quantity: string;
      credit_amount: string;
    }>(
      `SELECT
         ss.sales_party_id,
         COALESCE(MAX(d.party_name), MAX(sp.business_name)) AS party_name,
         TO_CHAR(MIN(COALESCE(d.dispatch_date, d.created_at::date)), 'YYYY-MM-DD') AS first_sale_date,
         TO_CHAR(MAX(COALESCE(d.dispatch_date, d.created_at::date)), 'YYYY-MM-DD') AS last_sale_date,
         COUNT(DISTINCT ss.id)::text AS order_count,
         COUNT(DISTINCT d.id)::text AS invoice_count,
         COALESCE(SUM(dl.packet_count), 0)::text AS bags,
         COALESCE(SUM(dl.quantity), 0)::text AS quantity,
         COALESCE(SUM(dl.amount), 0)::text AS sale_amount,
         COALESCE(SUM(COALESCE(cn_agg.credit_bags, 0)), 0)::text AS credit_bags,
         COALESCE(SUM(COALESCE(cn_agg.credit_quantity, 0)), 0)::text AS credit_quantity,
         COALESCE(SUM(COALESCE(cn_agg.credit_amount, 0)), 0)::text AS credit_amount
       FROM invoice_dispatches d
       JOIN sales_saudas ss ON ss.id = d.sales_sauda_id
       JOIN invoice_dispatch_lines dl ON dl.invoice_dispatch_id = d.id
       LEFT JOIN sales_parties sp ON sp.id = ss.sales_party_id
       ${lineCreditJoin}
       WHERE ${baseWhere}
       GROUP BY ss.sales_party_id
       ORDER BY MAX(COALESCE(d.dispatch_date, d.created_at::date)) DESC,
                COALESCE(MAX(d.party_name), MAX(sp.business_name))`,
      baseParams
    );

    let rows = result.rows.map((r) => {
      const gross_bags = Number(r.bags);
      const gross_quantity = Number(r.quantity);
      const gross_sale_amount = Number(r.sale_amount);
      const credit_bags = Number(r.credit_bags);
      const credit_quantity = Number(r.credit_quantity);
      const credit_amount = Number(r.credit_amount);
      return {
        sales_party_id: r.sales_party_id,
        party_name: r.party_name,
        first_sale_date: r.first_sale_date,
        last_sale_date: r.last_sale_date,
        order_count: Number(r.order_count),
        invoice_count: Number(r.invoice_count),
        gross_bags,
        gross_quantity,
        gross_sale_amount,
        credit_bags,
        credit_quantity,
        credit_amount,
        bags: netNonNegative(gross_bags, credit_bags),
        quantity: netNonNegative(gross_quantity, credit_quantity),
        sale_amount: netMoney(gross_sale_amount, credit_amount),
      };
    });

    if (view === 'new_customers') {
      // Lifetime first sale for salesman must fall in [from, to] (same as monthly KPI)
      const lifetime = await db.query<{
        sales_party_id: string;
        first_sale: string;
      }>(
        `SELECT
           ss.sales_party_id,
           TO_CHAR(MIN(COALESCE(d.dispatch_date, d.created_at::date)), 'YYYY-MM-DD') AS first_sale
         FROM invoice_dispatches d
         JOIN sales_saudas ss ON ss.id = d.sales_sauda_id
         WHERE d.status = 'confirmed'
           AND ss.salesman_id = $1
           AND ss.movement_type = 'sale'
         GROUP BY ss.sales_party_id`,
        [salesmanId]
      );
      const firstByParty = new Map(
        lifetime.rows.map((r) => [r.sales_party_id, r.first_sale])
      );
      rows = rows.filter((r) => {
        const first = firstByParty.get(r.sales_party_id);
        if (!first) return false;
        if (filters.from && first < filters.from) return false;
        if (filters.to && first > filters.to) return false;
        return true;
      });
    }

    const gross_bags = rows.reduce((s, r) => s + r.gross_bags, 0);
    const gross_quantity = rows.reduce((s, r) => s + r.gross_quantity, 0);
    const gross_sale_amount = round2(rows.reduce((s, r) => s + r.gross_sale_amount, 0));
    const credit_bags = rows.reduce((s, r) => s + r.credit_bags, 0);
    const credit_quantity = rows.reduce((s, r) => s + r.credit_quantity, 0);
    const credit_amount = round2(rows.reduce((s, r) => s + r.credit_amount, 0));

    return {
      salesman_id: salesmanId,
      salesman_name: salesman.name,
      from: filters.from ?? null,
      to: filters.to ?? null,
      view,
      rice_type: null,
      summary: {
        row_count: rows.length,
        total_bags: netNonNegative(gross_bags, credit_bags),
        total_quantity: netNonNegative(gross_quantity, credit_quantity),
        total_sale_amount: netMoney(gross_sale_amount, credit_amount),
        gross_bags,
        gross_quantity,
        gross_sale_amount,
        credit_bags,
        credit_quantity,
        credit_amount,
      },
      rows,
    };
  }

  async returns(filters: {
    salesmanId?: string;
    from?: string;
    to?: string;
  }): Promise<SalesReturnReportRow[]> {
    const salesmanId = requireSalesmanId(filters.salesmanId);
    const salesman = await salesmanDAO.findById(salesmanId);
    if (!salesman) throw new NotFoundError('Salesman not found');

    const params: unknown[] = [salesmanId];
    let dateFilter = '';
    let i = 2;
    if (filters.from) {
      dateFilter += ` AND COALESCE(cn.credit_note_date, cn.created_at::date) >= $${i++}::date`;
      params.push(filters.from);
    }
    if (filters.to) {
      dateFilter += ` AND COALESCE(cn.credit_note_date, cn.created_at::date) <= $${i++}::date`;
      params.push(filters.to);
    }

    const result = await db.query<{
      credit_note_id: string;
      credit_note_number: string;
      return_date: string | null;
      sale_invoice: string | null;
      customer: string | null;
      rice_type: string | null;
      product_id: string;
      bags: string | null;
      quantity: string;
      return_amount: string;
      reason: string | null;
    }>(
      `SELECT
         cn.id AS credit_note_id,
         cn.credit_note_number,
         TO_CHAR(COALESCE(cn.credit_note_date, cn.created_at::date), 'YYYY-MM-DD') AS return_date,
         d.internal_invoice_number AS sale_invoice,
         COALESCE(d.party_name, sp.business_name) AS customer,
         p.rice_type,
         cnl.product_id,
         CASE
           WHEN pkg.holding_capacity IS NOT NULL AND pkg.holding_capacity > 0
             THEN ROUND(COALESCE(cnl.quantity_credited, cnl.quantity_returned) / pkg.holding_capacity)::text
           ELSE NULL
         END AS bags,
         COALESCE(cnl.quantity_credited, cnl.quantity_returned)::text AS quantity,
         COALESCE(cnl.final_amount, ROUND((COALESCE(cnl.quantity_credited, cnl.quantity_returned) * COALESCE(dl.rate, 0))::numeric, 2))::text AS return_amount,
         cn.reason
       FROM credit_notes cn
       JOIN sales_saudas ss ON ss.id = cn.sales_sauda_id
       JOIN invoice_dispatches d ON d.id = cn.invoice_dispatch_id
       LEFT JOIN sales_parties sp ON sp.id = ss.sales_party_id
       JOIN credit_note_lines cnl ON cnl.credit_note_id = cn.id
       LEFT JOIN products p ON p.id = cnl.product_id
       LEFT JOIN invoice_dispatch_lines dl ON dl.id = cnl.invoice_dispatch_line_id
       LEFT JOIN packaging pkg ON pkg.id = dl.packaging_id
       WHERE cn.status = 'posted'
         AND ss.salesman_id = $1
         AND ss.movement_type = 'sale'
         ${dateFilter}
       ORDER BY COALESCE(cn.credit_note_date, cn.created_at::date) DESC, cn.credit_note_number`,
      params
    );

    return result.rows.map((r) => ({
      credit_note_id: r.credit_note_id,
      credit_note_number: r.credit_note_number,
      return_date: r.return_date,
      sale_invoice: r.sale_invoice,
      customer: r.customer,
      rice_type: r.rice_type,
      product_id: r.product_id,
      bags: r.bags != null ? Number(r.bags) : null,
      quantity: Number(r.quantity),
      return_amount: Number(r.return_amount),
      reason: r.reason,
    }));
  }

  async commission(filters: {
    salesmanId?: string;
    status?: 'pending' | 'approved' | 'paid';
    from?: string;
    to?: string;
    view?: 'transaction' | 'monthly';
  }) {
    if (filters.view === 'monthly') {
      return {
        view: 'monthly' as const,
        rows: await salesmanCommissionEntryDAO.monthlyTotals({
          salesmanId: filters.salesmanId,
          from: filters.from,
          to: filters.to,
        }),
      };
    }
    const { rows: entries } = await salesmanCommissionEntryDAO.list({
      salesmanId: filters.salesmanId,
      status: filters.status,
      from: filters.from,
      to: filters.to,
    });
    return {
      view: 'transaction' as const,
      rows: entries,
      totals: {
        pending: entries
          .filter((e) => e.status === 'pending')
          .reduce((s, e) => s + e.commission_amount, 0),
        approved: entries
          .filter((e) => e.status === 'approved')
          .reduce((s, e) => s + e.commission_amount, 0),
        paid: entries
          .filter((e) => e.status === 'paid')
          .reduce((s, e) => s + e.commission_amount, 0),
        net: entries.reduce((s, e) => s + e.commission_amount, 0),
      },
    };
  }

  async outstanding(filters: {
    salesmanId?: string;
  }): Promise<OutstandingReportRow[]> {
    const salesmanId = requireSalesmanId(filters.salesmanId);
    const salesman = await salesmanDAO.findById(salesmanId);
    if (!salesman) throw new NotFoundError('Salesman not found');

    const result = await db.query<{
      salesman_id: string;
      salesman_name: string | null;
      party_name: string;
      invoice_number: string;
      invoice_date: string | null;
      due_date: string | null;
      payment_terms: string | null;
      invoice_amount: string;
      credit_amount: string;
      outstanding_amount: string;
      ageing_days: string;
    }>(
      `SELECT
         ss.salesman_id,
         sm.name AS salesman_name,
         COALESCE(d.party_name, sp.business_name) AS party_name,
         d.internal_invoice_number AS invoice_number,
         TO_CHAR(COALESCE(d.dispatch_date, d.created_at::date), 'YYYY-MM-DD') AS invoice_date,
         TO_CHAR(
           COALESCE(d.dispatch_date, d.created_at::date)
             + (
               COALESCE(
                 NULLIF(substring(ss.payment_terms from '([0-9]+)'), ''),
                 '0'
               ) || ' days'
             )::interval,
           'YYYY-MM-DD'
         ) AS due_date,
         ss.payment_terms AS payment_terms,
         COALESCE(inv.invoice_amount, 0)::text AS invoice_amount,
         COALESCE(cred.credit_amount, 0)::text AS credit_amount,
         GREATEST(0, COALESCE(inv.invoice_amount, 0) - COALESCE(cred.credit_amount, 0))::text
           AS outstanding_amount,
         (
           CURRENT_DATE
           - (
             COALESCE(d.dispatch_date, d.created_at::date)
               + (
                 COALESCE(
                   NULLIF(substring(ss.payment_terms from '([0-9]+)'), ''),
                   '0'
                 ) || ' days'
               )::interval
           )::date
         )::text AS ageing_days
       FROM invoice_dispatches d
       JOIN sales_saudas ss ON ss.id = d.sales_sauda_id
       LEFT JOIN salesmen sm ON sm.id = ss.salesman_id
       LEFT JOIN sales_parties sp ON sp.id = ss.sales_party_id
       LEFT JOIN (
         SELECT invoice_dispatch_id, COALESCE(SUM(amount), 0) AS invoice_amount
         FROM invoice_dispatch_lines
         GROUP BY invoice_dispatch_id
       ) inv ON inv.invoice_dispatch_id = d.id
       LEFT JOIN (
         SELECT
           cn.invoice_dispatch_id,
           COALESCE(SUM(cn.total_credit_amount), 0) AS credit_amount
         FROM credit_notes cn
         WHERE cn.status = 'posted'
         GROUP BY cn.invoice_dispatch_id
       ) cred ON cred.invoice_dispatch_id = d.id
       WHERE d.status = 'confirmed'
         AND ss.salesman_id = $1
         AND ss.movement_type = 'sale'
         AND GREATEST(0, COALESCE(inv.invoice_amount, 0) - COALESCE(cred.credit_amount, 0)) > 0.009
       ORDER BY due_date ASC NULLS LAST, d.internal_invoice_number`,
      [salesmanId]
    );

    return result.rows.map((r) => {
      const ageingDays = Number(r.ageing_days);
      return {
        salesman_id: r.salesman_id,
        salesman_name: r.salesman_name,
        party_name: r.party_name,
        invoice_number: r.invoice_number,
        invoice_date: r.invoice_date,
        due_date: r.due_date,
        payment_terms: r.payment_terms,
        invoice_amount: Number(r.invoice_amount),
        credit_amount: Number(r.credit_amount),
        outstanding_amount: Number(r.outstanding_amount),
        ageing_days: ageingDays,
        ageing_bucket: ageingBucket(ageingDays),
      };
    });
  }
}

export const salesmanReportService = new SalesmanReportService();
