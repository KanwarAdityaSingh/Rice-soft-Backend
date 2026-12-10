import type { StockVoucherMovementRow } from '../dao/replenishment-stock-voucher.dao';
import { replenishmentStockVoucherDAO } from '../dao/replenishment-stock-voucher.dao';
import type {
  ReplenishmentStockVoucherLine,
  ReplenishmentStockVoucherQtyValue,
  ReplenishmentStockVoucherResponse,
  ReplenishmentStockVoucherSection,
} from '../models/replenishment.model';
import { roundMoney } from '../utils/invoice-dispatch-handling-charges';
import { quantityToKg, round3 } from './replenishment-engine';
import { godownService } from './godown.service';

function skuKey(productId: string, packagingId: string | null): string {
  return `${productId}::${packagingId ?? ''}`;
}

function parseDateOnly(s: string): string {
  return s.length >= 10 ? s.slice(0, 10) : s;
}

function inPeriod(documentDate: string, fromDate: string, toDate: string): boolean {
  const d = parseDateOnly(documentDate);
  return d >= fromDate && d <= toDate;
}

function beforePeriod(documentDate: string, fromDate: string): boolean {
  return parseDateOnly(documentDate) < fromDate;
}

function movementGroupKey(r: StockVoucherMovementRow): string {
  return [
    r.document_date,
    r.source_type,
    r.source_id ?? '',
    r.reference_type ?? '',
    r.product_id,
    r.packaging_id ?? '',
  ].join('|');
}

function lineKgFromDispatchRow(r: StockVoucherMovementRow): number {
  if (r.line_quantity == null) return 0;
  return quantityToKg(
    r.line_quantity,
    r.line_quantity_unit,
    r.holding_capacity,
    r.line_packet_count
  );
}

function proportionalValue(
  absKg: number,
  lineKg: number,
  lineAmount: number | null
): number {
  if (lineAmount == null || lineKg <= 0 || absKg <= 0) return 0;
  return roundMoney((absKg / lineKg) * lineAmount);
}

function proportionalBags(absKg: number, lineKg: number, lineBags: number | null): number {
  if (lineBags == null || lineKg <= 0 || absKg <= 0) return 0;
  return round3((absKg / lineKg) * lineBags);
}

function bagsFromKg(kg: number, capacity: number | null): number {
  if (capacity != null && capacity > 0) return round3(kg / capacity);
  return 0;
}

function bosPartyName(r: StockVoucherMovementRow): string | null {
  const name = r.dispatch_party_name?.trim() || r.cn_party_name?.trim();
  return name || null;
}

function resolveLineMeta(
  r: StockVoucherMovementRow,
  qtyKg: number
): {
  particulars: string;
  movement: 'Purchase' | 'Sale';
  movement_detail: string;
  bill_number: string | null;
} {
  const movement: 'Purchase' | 'Sale' = qtyKg > 0 ? 'Purchase' : 'Sale';
  const party = bosPartyName(r);

  if (r.source_type === 'sale_return') {
    return {
      particulars: party ?? 'Unknown party',
      movement,
      movement_detail: 'Sale return',
      bill_number: r.credit_note_number,
    };
  }
  if (r.source_type === 'godown_transfer') {
    return {
      particulars: party ?? 'Unknown party',
      movement,
      movement_detail: 'Godown transfer',
      bill_number: r.internal_invoice_number,
    };
  }
  if (r.source_type === 'sales_dispatch') {
    if (r.reference_type === 'invoice_dispatch_cancel') {
      return {
        particulars: party ?? 'Unknown party',
        movement,
        movement_detail: 'Dispatch cancel',
        bill_number: r.internal_invoice_number,
      };
    }
    if (r.to_godown_id) {
      return {
        particulars: party ?? 'Unknown party',
        movement,
        movement_detail: 'Godown transfer',
        bill_number: r.internal_invoice_number,
      };
    }
    return {
      particulars: party ?? 'Unknown party',
      movement,
      movement_detail: 'Sale',
      bill_number: r.internal_invoice_number,
    };
  }
  if (r.source_type === 'adjustment') {
    return {
      particulars: party ?? 'Stock adjustment',
      movement,
      movement_detail: 'Adjustment',
      bill_number: null,
    };
  }
  if (r.source_type === 'purchase_inward') {
    return {
      particulars: party ?? 'Purchase inward',
      movement,
      movement_detail: 'Purchase inward',
      bill_number: null,
    };
  }
  return {
    particulars: party ?? r.source_type,
    movement,
    movement_detail: r.source_type,
    bill_number: r.internal_invoice_number ?? r.credit_note_number,
  };
}

function toVoucherLineFields(meta: ReturnType<typeof resolveLineMeta>): {
  movement: 'Purchase' | 'Sale';
  movement_detail: string;
  bill_number: string | null;
  voucher_type: string;
  voucher_number: string | null;
} {
  return {
    movement: meta.movement,
    movement_detail: meta.movement_detail,
    bill_number: meta.bill_number,
    voucher_type: meta.movement,
    voucher_number: meta.bill_number,
  };
}

function movementLineValue(r: StockVoucherMovementRow, absKg: number): number {
  if (r.source_type === 'sale_return') {
    const lineKg = r.cn_line_quantity_credited ?? 0;
    return proportionalValue(absKg, lineKg, r.cn_line_taxable_amount);
  }
  const lineKg = lineKgFromDispatchRow(r);
  return proportionalValue(absKg, lineKg, r.line_amount);
}

function movementLineBags(r: StockVoucherMovementRow, absKg: number): number {
  if (r.source_type === 'sale_return') {
    const lineKg = r.cn_line_quantity_credited ?? 0;
    const idlBags = r.line_no_of_bags;
    return proportionalBags(absKg, lineKg, idlBags);
  }
  const lineKg = lineKgFromDispatchRow(r);
  return proportionalBags(absKg, lineKg, r.line_no_of_bags);
}

interface SkuMeta {
  product_id: string;
  packaging_id: string | null;
  product_name: string | null;
  brand_id: string | null;
  brand_name: string | null;
  holding_capacity: number | null;
  packet_type: string | null;
}

interface AggregatedMovement {
  meta: SkuMeta;
  document_date: string;
  created_at: Date;
  quantity_kg: number;
  source_type: string;
  sample: StockVoucherMovementRow;
}

class SkuRunningState {
  qtyKg = 0;
  value = 0;
  bags = 0;

  closingSnapshot(): ReplenishmentStockVoucherQtyValue {
    return {
      quantity_kg: round3(this.qtyKg),
      quantity_bags: round3(this.bags),
      value: roundMoney(this.value),
    };
  }

  applyMovement(qtyKg: number, movementValue: number, movementBags: number): void {
    if (qtyKg > 0) {
      this.qtyKg = round3(this.qtyKg + qtyKg);
      this.bags = round3(this.bags + movementBags);
      this.value = roundMoney(this.value + movementValue);
      return;
    }
    const outKg = Math.abs(qtyKg);
    const avgRate = this.qtyKg > 1e-9 ? this.value / this.qtyKg : 0;
    const valueOut =
      movementValue > 0 ? movementValue : roundMoney(avgRate * outKg);
    this.qtyKg = round3(this.qtyKg + qtyKg);
    this.bags = round3(this.bags - movementBags);
    this.value = roundMoney(Math.max(0, this.value - valueOut));
  }
}

function aggregateRawRows(rows: StockVoucherMovementRow[]): AggregatedMovement[] {
  const map = new Map<string, AggregatedMovement>();
  for (const r of rows) {
    const key = movementGroupKey(r);
    const existing = map.get(key);
    if (existing) {
      existing.quantity_kg = round3(existing.quantity_kg + r.quantity_change);
    } else {
      map.set(key, {
        meta: {
          product_id: r.product_id,
          packaging_id: r.packaging_id,
          product_name: r.product_name,
          brand_id: r.brand_id,
          brand_name: r.brand_name,
          holding_capacity: r.holding_capacity,
          packet_type: r.packet_type,
        },
        document_date: r.document_date,
        created_at: r.created_at,
        quantity_kg: round3(r.quantity_change),
        source_type: r.source_type,
        sample: r,
      });
    }
  }
  return [...map.values()].sort((a, b) => {
    if (a.document_date !== b.document_date) return a.document_date.localeCompare(b.document_date);
    const vn = (a.sample.internal_invoice_number ?? a.sample.credit_note_number ?? '').localeCompare(
      b.sample.internal_invoice_number ?? b.sample.credit_note_number ?? ''
    );
    if (vn !== 0) return vn;
    return a.created_at.getTime() - b.created_at.getTime();
  });
}

export class ReplenishmentStockVoucherService {
  async getStockVoucher(filters: {
    godown_id: string;
    from_date: string;
    to_date: string;
    product_id?: string;
    packaging_id?: string;
  }): Promise<ReplenishmentStockVoucherResponse> {
    const fromDate = parseDateOnly(filters.from_date);
    const toDate = parseDateOnly(filters.to_date);
    await godownService.assertActive(filters.godown_id);
    const godown_name = await replenishmentStockVoucherDAO.getGodownName(filters.godown_id);

    const raw = await replenishmentStockVoucherDAO.listMovementsUpTo({
      godown_id: filters.godown_id,
      product_id: filters.product_id,
      packaging_id: filters.packaging_id,
      to_date: toDate,
    });

    const aggregated = aggregateRawRows(raw);

    const skuStates = new Map<string, SkuRunningState>();
    const skuMeta = new Map<string, SkuMeta>();
    const periodMovementsBySku = new Map<string, AggregatedMovement[]>();

    const ensureSku = (key: string, meta: SkuMeta): SkuRunningState => {
      if (!skuMeta.has(key)) skuMeta.set(key, meta);
      let st = skuStates.get(key);
      if (!st) {
        st = new SkuRunningState();
        skuStates.set(key, st);
      }
      return st;
    };

    const applyToState = (state: SkuRunningState, m: AggregatedMovement, meta: SkuMeta): void => {
      const absKg = Math.abs(m.quantity_kg);
      const mValue = movementLineValue(m.sample, absKg);
      let mBags = movementLineBags(m.sample, absKg);
      if (mBags <= 0 && meta.holding_capacity) {
        mBags = bagsFromKg(absKg, meta.holding_capacity);
      }
      state.applyMovement(m.quantity_kg, mValue, mBags);
    };

    for (const m of aggregated) {
      const key = skuKey(m.meta.product_id, m.meta.packaging_id);
      ensureSku(key, m.meta);
      if (inPeriod(m.document_date, fromDate, toDate)) {
        if (!periodMovementsBySku.has(key)) periodMovementsBySku.set(key, []);
        periodMovementsBySku.get(key)!.push(m);
      }
    }

    for (const [key, meta] of skuMeta) {
      const openingState = new SkuRunningState();
      for (const m of aggregated) {
        if (skuKey(m.meta.product_id, m.meta.packaging_id) !== key) continue;
        if (!beforePeriod(m.document_date, fromDate)) continue;
        applyToState(openingState, m, meta);
      }
      skuStates.set(key, openingState);
    }

    const sectionKeys = new Set<string>([...periodMovementsBySku.keys(), ...skuStates.keys()]);
    const sections: ReplenishmentStockVoucherSection[] = [];

    const sortedKeys = [...sectionKeys].filter((k) => {
      const hasPeriod = (periodMovementsBySku.get(k)?.length ?? 0) > 0;
      const st = skuStates.get(k);
      const hasOpening =
        st &&
        (Math.abs(st.qtyKg) > 1e-6 || Math.abs(st.value) > 0.01 || Math.abs(st.bags) > 1e-6);
      return hasPeriod || hasOpening;
    });

    sortedKeys.sort((a, b) => {
      const ma = skuMeta.get(a);
      const mb = skuMeta.get(b);
      const ba = (ma?.brand_name ?? '').localeCompare(mb?.brand_name ?? '');
      if (ba !== 0) return ba;
      const na = (ma?.product_name ?? '').localeCompare(mb?.product_name ?? '');
      if (na !== 0) return na;
      return (ma?.holding_capacity ?? 0) - (mb?.holding_capacity ?? 0);
    });

    for (const key of sortedKeys) {
      const meta = skuMeta.get(key)!;
      const state = skuStates.get(key) ?? new SkuRunningState();
      const opening = state.closingSnapshot();
      const lines: ReplenishmentStockVoucherLine[] = [];

      lines.push({
        row_type: 'opening',
        date: fromDate,
        particulars: 'Opening Balance',
        movement: null,
        movement_detail: null,
        bill_number: null,
        voucher_type: null,
        voucher_number: null,
        inward: null,
        outward: null,
        closing: { ...opening },
      });

      const periodMoves = periodMovementsBySku.get(key) ?? [];
      for (const m of periodMoves) {
        const absKg = Math.abs(m.quantity_kg);
        const mValue = movementLineValue(m.sample, absKg);
        let mBags = movementLineBags(m.sample, absKg);
        if (mBags <= 0 && meta.holding_capacity) {
          mBags = bagsFromKg(absKg, meta.holding_capacity);
        }
        state.applyMovement(m.quantity_kg, mValue, mBags);
        const lineMeta = resolveLineMeta(m.sample, m.quantity_kg);
        const side: ReplenishmentStockVoucherQtyValue = {
          quantity_kg: round3(absKg),
          quantity_bags: round3(mBags),
          value: roundMoney(mValue),
        };
        lines.push({
          row_type: 'movement',
          date: m.document_date,
          particulars: lineMeta.particulars,
          ...toVoucherLineFields(lineMeta),
          inward: m.quantity_kg > 0 ? side : null,
          outward: m.quantity_kg < 0 ? side : null,
          closing: state.closingSnapshot(),
        });
      }

      sections.push({
        product_id: meta.product_id,
        product_name: meta.product_name,
        brand_id: meta.brand_id,
        brand_name: meta.brand_name,
        packaging_id: meta.packaging_id,
        holding_capacity: meta.holding_capacity,
        packet_type: meta.packet_type,
        alt_unit_label: 'BAG',
        primary_unit_label: 'KG',
        opening,
        lines,
        closing: state.closingSnapshot(),
      });
    }

    const flat_lines: ReplenishmentStockVoucherLine[] = [];
    for (const sec of sections) {
      for (const line of sec.lines) {
        flat_lines.push({
          ...line,
          product_id: sec.product_id,
          product_name: sec.product_name,
          brand_id: sec.brand_id,
          brand_name: sec.brand_name,
          packaging_id: sec.packaging_id,
          holding_capacity: sec.holding_capacity,
        });
      }
    }

    return {
      godown_id: filters.godown_id,
      godown_name,
      from_date: fromDate,
      to_date: toDate,
      filter: {
        product_id: filters.product_id ?? null,
        packaging_id: filters.packaging_id ?? null,
      },
      sections,
      flat_lines,
    };
  }
}

export const replenishmentStockVoucherService = new ReplenishmentStockVoucherService();