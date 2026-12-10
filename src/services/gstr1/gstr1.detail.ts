import { loadSalesDocumentContext } from '../masters-india-sales-document.service';
import { isB2bBuyer, resolveExempBucket } from './gstr1.classify';
import {
  loadGstr1CreditNoteContribution,
  summarizeLineItems,
  type Gstr1LineItem,
} from './gstr1.contributions';
import { findCreditNotesForGstr1, type Gstr1CreditNoteRow } from './gstr1.credit-note-query';
import { findDispatchesForGstr1 } from './gstr1.dispatch-query';
import {
  mapUqcForGstr,
  normalizeGstrHsn,
} from './gstr1.aggregate';
import { gstr1DecimalString } from './gstr1.format';
import type { ExempBucket, Gstr1DispatchRow } from './gstr1.types';

export type Gstr1DocumentSource = 'bill_of_supply' | 'credit_note';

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
  source: Gstr1DocumentSource;
  /** True when dispatch is godown-to-godown transfer (to_godown_id set) */
  is_godown_transfer: boolean;
  invoice_dispatch_id: string;
  credit_note_id: string | null;
  /** Bill number for BoS; credit note number when source=credit_note */
  document_number: string;
  /** Underlying sales invoice number (BoS internal number); set for both BoS and CN */
  internal_invoice_number: string;
  credit_note_number: string | null;
  dispatch_date: string | null;
  /** BoS dispatch_date or CN credit_note_date */
  document_date: string | null;
  status: 'confirmed' | 'cancelled' | 'posted' | 'draft';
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
  /** Posted credit notes reduce return totals; shown positive here for readability */
  reduces_gstr1_totals: boolean;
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

function mapLines(items: Gstr1LineItem[]): Gstr1LineDetail[] {
  return items.map((row) => ({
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

function cancelledBillDetail(row: Gstr1DispatchRow): Gstr1DispatchDetail {
  return {
    source: 'bill_of_supply',
    is_godown_transfer: row.is_godown_transfer,
    invoice_dispatch_id: row.id,
    credit_note_id: null,
    document_number: row.internal_invoice_number,
    internal_invoice_number: row.internal_invoice_number,
    credit_note_number: null,
    dispatch_date: row.dispatch_date,
    document_date: row.dispatch_date,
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
    reduces_gstr1_totals: false,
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

function cancelledCreditNoteDetail(row: Gstr1CreditNoteRow): Gstr1DispatchDetail {
  return {
    source: 'credit_note',
    is_godown_transfer: row.is_godown_transfer,
    invoice_dispatch_id: row.invoice_dispatch_id,
    credit_note_id: row.id,
    document_number: row.credit_note_number,
    internal_invoice_number: row.internal_invoice_number,
    credit_note_number: row.credit_note_number,
    dispatch_date: null,
    document_date: row.credit_note_date,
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
    reduces_gstr1_totals: false,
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

function matchesSection(
  d: Gstr1DispatchDetail,
  section: Gstr1DetailSection,
  exempBucketFilter: ExempBucket | null,
  hsnFilter: string | null
): boolean {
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
}

export async function buildGstr1DispatchDetails(
  query: Gstr1DispatchDetailsQuery
): Promise<Gstr1DispatchDetailsResult> {
  const gstin = query.gstin.trim().toUpperCase();
  const section: Gstr1DetailSection = query.section ?? 'all';
  const exempBucketFilter = query.exemp_bucket ?? null;
  const hsnFilter = query.hsn?.trim() || null;

  const dispatchRows = await findDispatchesForGstr1(gstin, query.month);
  const creditNoteRows = await findCreditNotesForGstr1(gstin, query.month);
  const details: Gstr1DispatchDetail[] = [];

  for (const row of dispatchRows) {
    if (row.status === 'cancelled') {
      details.push(cancelledBillDetail(row));
      continue;
    }

    try {
      const ctx = await loadSalesDocumentContext(row.id);
      if (ctx.sellerGstin !== gstin) {
        details.push({
          source: 'bill_of_supply',
          is_godown_transfer: row.is_godown_transfer,
          invoice_dispatch_id: row.id,
          credit_note_id: null,
          document_number: row.internal_invoice_number,
          internal_invoice_number: row.internal_invoice_number,
          credit_note_number: null,
          dispatch_date: row.dispatch_date,
          document_date: row.dispatch_date,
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
          reduces_gstr1_totals: false,
          counts_toward: { exemp: false, hsn_b2b: false, hsn_b2c: false, docs: true },
          lines: [],
          skip_reason: `Seller GSTIN ${ctx.sellerGstin} does not match ${gstin}`,
        });
        continue;
      }

      const bucket = resolveExempBucket(ctx);
      const b2b = isB2bBuyer(ctx);
      const { exemptTotal, taxableGstTotal } = summarizeLineItems(
        ctx.itemRows.map((line) => ({
          description: line.description,
          hsn: line.hsn,
          unit: line.unit,
          quantity: line.quantity,
          taxableAmount: line.taxableAmount,
          gstPercent: line.gstPercent,
          cgstAmount: line.cgstAmount,
          sgstAmount: line.sgstAmount,
          igstAmount: line.igstAmount,
          totalItemValue: line.totalItemValue,
        }))
      );

      details.push({
        source: 'bill_of_supply',
        is_godown_transfer: row.is_godown_transfer,
        invoice_dispatch_id: row.id,
        credit_note_id: null,
        document_number: ctx.documentNumber,
        internal_invoice_number: ctx.documentNumber,
        credit_note_number: null,
        dispatch_date: row.dispatch_date,
        document_date: row.dispatch_date,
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
        taxable_value: gstr1DecimalString(taxableGstTotal),
        reduces_gstr1_totals: false,
        counts_toward: {
          exemp: exemptTotal > 0,
          hsn_b2b: b2b,
          hsn_b2c: !b2b,
          docs: true,
        },
        lines: mapLines(
          ctx.itemRows.map((line) => ({
            description: line.description,
            hsn: line.hsn,
            unit: line.unit,
            quantity: line.quantity,
            taxableAmount: line.taxableAmount,
            gstPercent: line.gstPercent,
            cgstAmount: line.cgstAmount,
            sgstAmount: line.sgstAmount,
            igstAmount: line.igstAmount,
            totalItemValue: line.totalItemValue,
          }))
        ),
        skip_reason: null,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      details.push({
        source: 'bill_of_supply',
        is_godown_transfer: row.is_godown_transfer,
        invoice_dispatch_id: row.id,
        credit_note_id: null,
        document_number: row.internal_invoice_number,
        internal_invoice_number: row.internal_invoice_number,
        credit_note_number: null,
        dispatch_date: row.dispatch_date,
        document_date: row.dispatch_date,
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
        reduces_gstr1_totals: false,
        counts_toward: { exemp: false, hsn_b2b: false, hsn_b2c: false, docs: true },
        lines: [],
        skip_reason: msg,
      });
    }
  }

  for (const row of creditNoteRows) {
    if (row.status === 'cancelled') {
      details.push(cancelledCreditNoteDetail(row));
      continue;
    }

    try {
      const contribution = await loadGstr1CreditNoteContribution(row.id);
      const ctx = contribution.salesContext;
      if (ctx.sellerGstin !== gstin) {
        details.push({
          source: 'credit_note',
          is_godown_transfer: row.is_godown_transfer,
          invoice_dispatch_id: row.invoice_dispatch_id,
          credit_note_id: row.id,
          document_number: contribution.creditNoteNumber,
          internal_invoice_number: contribution.internalInvoiceNumber,
          credit_note_number: contribution.creditNoteNumber,
          dispatch_date: null,
          document_date: contribution.creditNoteDate,
          status: 'posted',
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
          reduces_gstr1_totals: false,
          counts_toward: { exemp: false, hsn_b2b: false, hsn_b2c: false, docs: true },
          lines: [],
          skip_reason: `Seller GSTIN ${ctx.sellerGstin} does not match ${gstin}`,
        });
        continue;
      }

      const bucket = resolveExempBucket(ctx);
      const b2b = isB2bBuyer(ctx);
      const { exemptTotal, taxableGstTotal } = contribution;

      details.push({
        source: 'credit_note',
        is_godown_transfer: row.is_godown_transfer,
        invoice_dispatch_id: row.invoice_dispatch_id,
        credit_note_id: row.id,
        document_number: contribution.creditNoteNumber,
        internal_invoice_number: contribution.internalInvoiceNumber,
        credit_note_number: contribution.creditNoteNumber,
        dispatch_date: null,
        document_date: contribution.creditNoteDate,
        status: 'posted',
        sales_sauda_id: ctx.dispatch.sales_sauda_id,
        godown_name: ctx.godown.name,
        party_name: ctx.dispatch.party_name ?? ctx.salesParty.business_name ?? null,
        buyer_gstin: ctx.buyerGstin,
        seller_gstin: ctx.sellerGstin,
        supply_channel: b2b ? 'b2b' : 'b2c',
        exemp_bucket: bucket,
        inter_state_supply: ctx.interState,
        invoice_value: gstr1DecimalString(contribution.creditTotal),
        exempt_value: gstr1DecimalString(exemptTotal),
        taxable_value: gstr1DecimalString(taxableGstTotal),
        reduces_gstr1_totals: true,
        counts_toward: {
          exemp: exemptTotal > 0,
          hsn_b2b: b2b,
          hsn_b2c: !b2b,
          docs: true,
        },
        lines: mapLines(contribution.lines),
        skip_reason: null,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      details.push({
        source: 'credit_note',
        is_godown_transfer: row.is_godown_transfer,
        invoice_dispatch_id: row.invoice_dispatch_id,
        credit_note_id: row.id,
        document_number: row.credit_note_number,
        internal_invoice_number: row.internal_invoice_number,
        credit_note_number: row.credit_note_number,
        dispatch_date: null,
        document_date: row.credit_note_date,
        status: 'posted',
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
        reduces_gstr1_totals: true,
        counts_toward: { exemp: false, hsn_b2b: false, hsn_b2c: false, docs: true },
        lines: [],
        skip_reason: msg,
      });
    }
  }

  const filtered = details.filter((d) =>
    matchesSection(d, section, exempBucketFilter, hsnFilter)
  );

  filtered.sort((a, b) => {
    const da = a.document_date || '';
    const db = b.document_date || '';
    if (da !== db) return da.localeCompare(db);
    return a.document_number.localeCompare(b.document_number);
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