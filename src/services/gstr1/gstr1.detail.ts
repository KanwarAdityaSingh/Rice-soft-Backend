import { loadSalesDocumentContext } from '../masters-india-sales-document.service';
import { isB2bBuyer, resolveExempBucket } from './gstr1.classify';
import { findDispatchesForGstr1 } from './gstr1.dispatch-query';
import {
  mapUqcForGstr,
  normalizeGstrHsn,
} from './gstr1.aggregate';
import { gstr1DecimalString } from './gstr1.format';
import type { ExempBucket, Gstr1DispatchRow } from './gstr1.types';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export interface Gstr1LineDetail {
  description: string;
  hsn: string;
  gstrHsn: string;
  uqc: string;
  quantity: string;
  totalValue: string;
  taxableValue: string;
  gstPercent: string;
  integratedTax: string;
  centralTax: string;
  stateUtTax: string;
}

export interface Gstr1DispatchDetail {
  invoice_dispatch_id: string;
  internal_invoice_number: string;
  dispatch_date: string | null;
  status: 'confirmed' | 'cancelled';
  sales_sauda_id: string | null;
  godown_name: string | null;
  party_name: string | null;
  buyer_gstin: string | null;
  seller_gstin: string | null;
  supply_channel: 'b2b' | 'b2c' | null;
  exemp_bucket: ExempBucket | null;
  inter_state_supply: boolean | null;
  invoice_value: string | null;
  exempt_value: string | null;
  taxable_value: string | null;
  counts_toward: {
    exemp: boolean;
    hsn_b2b: boolean;
    hsn_b2c: boolean;
    docs: boolean;
  };
  lines: Gstr1LineDetail[];
  skip_reason: string | null;
}

export type Gstr1DetailSection = 'all' | 'exemp' | 'hsn_b2b' | 'hsn_b2c' | 'docs';

export interface Gstr1DispatchDetailsQuery {
  gstin: string;
  month: string;
  section?: Gstr1DetailSection;
  exemp_bucket?: ExempBucket;
  hsn?: string;
}

export interface Gstr1DispatchDetailsResult {
  meta: {
    gstin: string;
    calendarMonth: string;
    filter: {
      section: Gstr1DetailSection;
      exemp_bucket: ExempBucket | null;
      hsn: string | null;
    };
    totalMatching: number;
  };
  dispatches: Gstr1DispatchDetail[];
}

function mapLinesFromContext(
  ctx: Awaited<ReturnType<typeof loadSalesDocumentContext>>
): Gstr1LineDetail[] {
  return ctx.itemRows.map((row) => ({
    description: row.description,
    hsn: row.hsn,
    gstrHsn: normalizeGstrHsn(row.hsn),
    uqc: mapUqcForGstr(row.unit),
    quantity: gstr1DecimalString(row.quantity),
    totalValue: gstr1DecimalString(row.totalItemValue),
    taxableValue: gstr1DecimalString(row.taxableAmount),
    gstPercent: gstr1DecimalString(row.gstPercent),
    integratedTax: gstr1DecimalString(row.igstAmount),
    centralTax: gstr1DecimalString(row.cgstAmount),
    stateUtTax: gstr1DecimalString(row.sgstAmount),
  }));
}

function cancelledDetail(row: Gstr1DispatchRow): Gstr1DispatchDetail {
  return {
    invoice_dispatch_id: row.id,
    internal_invoice_number: row.internal_invoice_number,
    dispatch_date: row.dispatch_date,
    status: 'cancelled',
    sales_sauda_id: null,
    godown_name: null,
    party_name: null,
    buyer_gstin: null,
    seller_gstin: null,
    supply_channel: null,
    exemp_bucket: null,
    inter_state_supply: null,
    invoice_value: null,
    exempt_value: null,
    taxable_value: null,
    counts_toward: {
      exemp: false,
      hsn_b2b: false,
      hsn_b2c: false,
      docs: true,
    },
    lines: [],
    skip_reason: null,
  };
}

export async function buildGstr1DispatchDetails(
  query: Gstr1DispatchDetailsQuery
): Promise<Gstr1DispatchDetailsResult> {
  const gstin = query.gstin.trim().toUpperCase();
  const section: Gstr1DetailSection = query.section ?? 'all';
  const exempBucketFilter = query.exemp_bucket ?? null;
  const hsnFilter = query.hsn?.trim() || null;

  const dispatchRows = await findDispatchesForGstr1(gstin, query.month);
  const details: Gstr1DispatchDetail[] = [];

  for (const row of dispatchRows) {
    if (row.status === 'cancelled') {
      details.push(cancelledDetail(row));
      continue;
    }

    try {
      const ctx = await loadSalesDocumentContext(row.id);
      if (ctx.sellerGstin !== gstin) {
        details.push({
          invoice_dispatch_id: row.id,
          internal_invoice_number: row.internal_invoice_number,
          dispatch_date: row.dispatch_date,
          status: 'confirmed',
          sales_sauda_id: ctx.dispatch.sales_sauda_id,
          godown_name: ctx.godown.name,
          party_name: ctx.dispatch.party_name ?? ctx.salesParty.business_name ?? null,
          buyer_gstin: ctx.buyerGstin,
          seller_gstin: ctx.sellerGstin,
          supply_channel: null,
          exemp_bucket: null,
          inter_state_supply: null,
          invoice_value: null,
          exempt_value: null,
          taxable_value: null,
          counts_toward: { exemp: false, hsn_b2b: false, hsn_b2c: false, docs: true },
          lines: [],
          skip_reason: `Seller GSTIN ${ctx.sellerGstin} does not match ${gstin}`,
        });
        continue;
      }

      const bucket = resolveExempBucket(ctx);
      const b2b = isB2bBuyer(ctx);
      let exemptTotal = 0;
      let taxableTotal = 0;
      for (const line of ctx.itemRows) {
        if (line.gstPercent === 0) {
          exemptTotal += line.totalItemValue;
        } else {
          taxableTotal += line.totalItemValue;
        }
      }
      exemptTotal = round2(exemptTotal);
      taxableTotal = round2(taxableTotal);

      const lines = mapLinesFromContext(ctx);

      details.push({
        invoice_dispatch_id: row.id,
        internal_invoice_number: ctx.documentNumber,
        dispatch_date: row.dispatch_date,
        status: 'confirmed',
        sales_sauda_id: ctx.dispatch.sales_sauda_id,
        godown_name: ctx.godown.name,
        party_name: ctx.dispatch.party_name ?? ctx.salesParty.business_name ?? null,
        buyer_gstin: ctx.buyerGstin,
        seller_gstin: ctx.sellerGstin,
        supply_channel: b2b ? 'b2b' : 'b2c',
        exemp_bucket: bucket,
        inter_state_supply: ctx.interState,
        invoice_value: gstr1DecimalString(ctx.totals.invoiceValue),
        exempt_value: gstr1DecimalString(exemptTotal),
        taxable_value: gstr1DecimalString(taxableTotal),
        counts_toward: {
          exemp: exemptTotal > 0,
          hsn_b2b: b2b,
          hsn_b2c: !b2b,
          docs: true,
        },
        lines,
        skip_reason: null,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      details.push({
        invoice_dispatch_id: row.id,
        internal_invoice_number: row.internal_invoice_number,
        dispatch_date: row.dispatch_date,
        status: 'confirmed',
        sales_sauda_id: null,
        godown_name: null,
        party_name: null,
        buyer_gstin: null,
        seller_gstin: null,
        supply_channel: null,
        exemp_bucket: null,
        inter_state_supply: null,
        invoice_value: null,
        exempt_value: null,
        taxable_value: null,
        counts_toward: { exemp: false, hsn_b2b: false, hsn_b2c: false, docs: true },
        lines: [],
        skip_reason: msg,
      });
    }
  }

  const filtered = details.filter((d) => {
    if (section === 'all') {
      return true;
    }
    if (section === 'docs') {
      return d.counts_toward.docs;
    }
    if (d.status === 'cancelled') {
      return false;
    }
    if (d.skip_reason) {
      return false;
    }
    if (section === 'exemp') {
      if (!d.counts_toward.exemp) return false;
      if (exempBucketFilter && d.exemp_bucket !== exempBucketFilter) return false;
      return true;
    }
    if (section === 'hsn_b2b') {
      if (!d.counts_toward.hsn_b2b) return false;
      if (hsnFilter && !d.lines.some((l) => l.gstrHsn === hsnFilter)) return false;
      return true;
    }
    if (section === 'hsn_b2c') {
      if (!d.counts_toward.hsn_b2c) return false;
      if (hsnFilter && !d.lines.some((l) => l.gstrHsn === hsnFilter)) return false;
      return true;
    }
    return true;
  });

  return {
    meta: {
      gstin,
      calendarMonth: query.month,
      filter: {
        section,
        exemp_bucket: exempBucketFilter,
        hsn: hsnFilter,
      },
      totalMatching: filtered.length,
    },
    dispatches: filtered,
  };
}