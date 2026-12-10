import { db } from '../database/connection';
import {
  REPLENISHMENT_LEDGER_DOCUMENT_DATE_SQL,
  REPLENISHMENT_LEDGER_DOCUMENT_JOINS,
} from '../utils/replenishment-ledger-date';

export interface StockVoucherMovementRow {
  ledger_id: string;
  product_id: string;
  packaging_id: string | null;
  product_name: string | null;
  brand_id: string | null;
  brand_name: string | null;
  holding_capacity: number | null;
  packet_type: string | null;
  quantity_change: number;
  source_type: string;
  source_id: string | null;
  reference_type: string | null;
  document_date: string;
  created_at: Date;
  dispatch_party_name: string | null;
  internal_invoice_number: string | null;
  to_godown_id: string | null;
  dispatch_from_godown_name: string | null;
  dispatch_to_godown_name: string | null;
  credit_note_number: string | null;
  cn_party_name: string | null;
  line_quantity: number | null;
  line_quantity_unit: string | null;
  line_packet_count: number | null;
  line_no_of_bags: number | null;
  line_amount: number | null;
  cn_line_quantity_credited: number | null;
  cn_line_taxable_amount: number | null;
}

export class ReplenishmentStockVoucherDAO {
  /** All movements up to `to_date` (document date) for opening + in-period rows. */
  async listMovementsUpTo(filters: {
    godown_id: string;
    product_id?: string;
    packaging_id?: string;
    to_date: string;
  }): Promise<StockVoucherMovementRow[]> {
    const params: unknown[] = [filters.godown_id, filters.to_date];
    let n = 3;
    let skuFilter = '';
    if (filters.product_id) {
      skuFilter += ` AND il.product_id = $${n++}`;
      params.push(filters.product_id);
    }
    if (filters.packaging_id) {
      skuFilter += ` AND il.packaging_id IS NOT DISTINCT FROM $${n++}`;
      params.push(filters.packaging_id);
    }

    const documentDateExpr = REPLENISHMENT_LEDGER_DOCUMENT_DATE_SQL.trim();
    const documentDateSelect = `TO_CHAR((${documentDateExpr}), 'YYYY-MM-DD')`;

    const result = await db.query<{
      ledger_id: string;
      product_id: string;
      packaging_id: string | null;
      product_name: string | null;
      brand_id: string | null;
      brand_name: string | null;
      holding_capacity: string | number | null;
      packet_type: string | null;
      quantity_change: string | number;
      source_type: string;
      source_id: string | null;
      reference_type: string | null;
      document_date: string;
      created_at: Date;
      dispatch_party_name: string | null;
      internal_invoice_number: string | null;
      to_godown_id: string | null;
      dispatch_from_godown_name: string | null;
      dispatch_to_godown_name: string | null;
      credit_note_number: string | null;
      cn_party_name: string | null;
      line_quantity: string | number | null;
      line_quantity_unit: string | null;
      line_packet_count: string | number | null;
      line_no_of_bags: string | number | null;
      line_amount: string | number | null;
      cn_line_quantity_credited: string | number | null;
      cn_line_taxable_amount: string | number | null;
    }>(
      `SELECT il.id AS ledger_id,
              il.product_id,
              il.packaging_id,
              p.name AS product_name,
              p.brand_id,
              COALESCE(NULLIF(TRIM(COALESCE(b.name, p.brand::text, '')), ''), 'Unbranded') AS brand_name,
              pkg.holding_capacity,
              pkg.packet_type,
              il.quantity_change,
              il.source_type,
              il.source_id,
              il.reference_type,
              ${documentDateSelect} AS document_date,
              il.created_at,
              d_doc.party_name AS dispatch_party_name,
              d_doc.internal_invoice_number,
              d_doc.to_godown_id,
              g_from.name AS dispatch_from_godown_name,
              g_to.name AS dispatch_to_godown_name,
              cn_doc.credit_note_number,
              d_cn.party_name AS cn_party_name,
              idl.quantity AS line_quantity,
              idl.quantity_unit AS line_quantity_unit,
              idl.packet_count AS line_packet_count,
              idl.no_of_bags AS line_no_of_bags,
              idl.amount AS line_amount,
              cnl.quantity_credited AS cn_line_quantity_credited,
              cnl.taxable_amount AS cn_line_taxable_amount
       FROM inventory_ledger il
       ${REPLENISHMENT_LEDGER_DOCUMENT_JOINS}
       LEFT JOIN invoice_dispatches gtd ON gtd.id = il.source_id
         AND il.source_type = 'godown_transfer'
       LEFT JOIN godowns g_from ON g_from.id = COALESCE(d_doc.godown_id, gtd.godown_id)
       LEFT JOIN godowns g_to ON g_to.id = COALESCE(d_doc.to_godown_id, gtd.to_godown_id)
       LEFT JOIN invoice_dispatches d_cn ON d_cn.id = cn_doc.invoice_dispatch_id
       LEFT JOIN products p ON p.id = il.product_id
       LEFT JOIN brands b ON b.id = p.brand_id
       LEFT JOIN packaging pkg ON pkg.id = il.packaging_id
       LEFT JOIN invoice_dispatch_lines idl
         ON idl.invoice_dispatch_id = COALESCE(d_doc.id, gtd.id)
        AND idl.product_id IS NOT DISTINCT FROM il.product_id
        AND idl.packaging_id IS NOT DISTINCT FROM il.packaging_id
       LEFT JOIN credit_note_lines cnl
         ON cnl.credit_note_id = cn_doc.id
        AND cnl.product_id IS NOT DISTINCT FROM il.product_id
       WHERE il.godown_id = $1
         AND (${documentDateExpr}) < ($2::date + INTERVAL '1 day')
         AND (
           il.source_type NOT IN ('sales_dispatch', 'godown_transfer')
           OR EXISTS (
             SELECT 1 FROM invoice_dispatches id_live WHERE id_live.id = il.source_id
           )
         )
         ${skuFilter}
       ORDER BY (${documentDateExpr}) ASC, il.created_at ASC, il.id ASC`,
      params
    );

    const num = (v: string | number | null | undefined): number | null => {
      if (v == null) return null;
      return typeof v === 'number' ? v : parseFloat(v);
    };

    return result.rows.map((r) => ({
      ledger_id: r.ledger_id,
      product_id: r.product_id,
      packaging_id: r.packaging_id,
      product_name: r.product_name,
      brand_id: r.brand_id,
      brand_name: r.brand_name,
      holding_capacity: num(r.holding_capacity),
      packet_type: r.packet_type,
      quantity_change: num(r.quantity_change) ?? 0,
      source_type: r.source_type,
      source_id: r.source_id,
      reference_type: r.reference_type,
      document_date: r.document_date,
      created_at: r.created_at,
      dispatch_party_name: r.dispatch_party_name,
      internal_invoice_number: r.internal_invoice_number,
      to_godown_id: r.to_godown_id,
      dispatch_from_godown_name: r.dispatch_from_godown_name,
      dispatch_to_godown_name: r.dispatch_to_godown_name,
      credit_note_number: r.credit_note_number,
      cn_party_name: r.cn_party_name,
      line_quantity: num(r.line_quantity),
      line_quantity_unit: r.line_quantity_unit,
      line_packet_count: num(r.line_packet_count),
      line_no_of_bags: num(r.line_no_of_bags),
      line_amount: num(r.line_amount),
      cn_line_quantity_credited: num(r.cn_line_quantity_credited),
      cn_line_taxable_amount: num(r.cn_line_taxable_amount),
    }));
  }

  async getGodownName(godownId: string): Promise<string> {
    const result = await db.query<{ name: string }>(`SELECT name FROM godowns WHERE id = $1`, [godownId]);
    return result.rows[0]?.name ?? '';
  }
}

export const replenishmentStockVoucherDAO = new ReplenishmentStockVoucherDAO();