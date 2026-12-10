import { appConfig } from '../../config/app.config';
import { isRegisteredGstin } from '../../constants/gst-state-codes';
import { LOT_SALE_HSN_CODE } from '../../constants/sales-lot-sale';
import type { SalesDocumentContext } from '../masters-india-sales-document.service';
import type { Gstr1LineItem } from './gstr1.contributions';
import { lineItemsFromSalesContext } from './gstr1.contributions';
import type { Gstr1ExempRow, Gstr1HsnRow } from './gstr1.types';

const HSN_COLUMNS = [
  'HSN',
  'Description',
  'UQC',
  'Total Quantity',
  'Total Value',
  'Rate',
  'Taxable Value',
  'Integrated Tax Amount',
  'Central Tax Amount',
  'State/UT Tax Amount',
  'Cess Amount',
];

const EXEMP_DESCRIPTIONS: Record<string, string> = {
  inter_registered: 'Inter-State supplies to registered persons',
  intra_registered: 'Intra-State supplies to registered persons',
  inter_unregistered: 'Inter-State supplies to unregistered persons',
  intra_unregistered: 'Intra-State supplies to unregistered persons',
};

export function emptyExempRows(): Gstr1ExempRow[] {
  return [
    { description: EXEMP_DESCRIPTIONS.inter_registered!, nilRated: 0, exempted: 0, nonGst: 0 },
    { description: EXEMP_DESCRIPTIONS.intra_registered!, nilRated: 0, exempted: 0, nonGst: 0 },
    { description: EXEMP_DESCRIPTIONS.inter_unregistered!, nilRated: 0, exempted: 0, nonGst: 0 },
    { description: EXEMP_DESCRIPTIONS.intra_unregistered!, nilRated: 0, exempted: 0, nonGst: 0 },
  ];
}

export function exempRowIndex(bucket: keyof typeof EXEMP_DESCRIPTIONS): number {
  const order = ['inter_registered', 'intra_registered', 'inter_unregistered', 'intra_unregistered'];
  return order.indexOf(bucket);
}

export function normalizeGstrHsn(hsn: string): string {
  const raw = (hsn || '').trim();
  if (raw === LOT_SALE_HSN_CODE || raw === '1006') {
    return appConfig.apis.mastersIndia.defaultHsnCode;
  }
  return raw || appConfig.apis.mastersIndia.defaultHsnCode;
}

export function mapUqcForGstr(unit: string): string {
  const u = (unit || '').trim().toUpperCase();
  if (u === 'KGS') return 'KGS-KILOGRAMS';
  if (u === 'PCS') return 'PCS-PIECES';
  return u;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function hsnDescriptionForGstr(_descriptions: string[]): string {
  return 'RICE';
}

type HsnAggKey = string;

export class HsnAggregator {
  private map = new Map<
    HsnAggKey,
    {
      hsn: string;
      descriptions: string[];
      uqc: string;
      rate: number;
      qty: number;
      totalValue: number;
      taxable: number;
      igst: number;
      cgst: number;
      sgst: number;
    }
  >();

  private key(hsn: string, uqc: string, rate: number): HsnAggKey {
    return `${hsn}|${uqc}|${rate}`;
  }

  addFromContext(ctx: SalesDocumentContext, b2b: boolean, multiplier = 1): void {
    const buyerIsB2b = isRegisteredGstin(ctx.buyerGstin);
    if (buyerIsB2b !== b2b) return;
    this.addLineItems(lineItemsFromSalesContext(ctx), multiplier);
  }

  /** multiplier 1 = bill of supply; −1 = credit note subtraction */
  addLineItems(lines: Gstr1LineItem[], multiplier = 1): void {
    const m = multiplier;
    for (const row of lines) {
      const hsn = normalizeGstrHsn(row.hsn);
      const uqc = mapUqcForGstr(row.unit);
      const rate = round2(row.gstPercent);
      const k = this.key(hsn, uqc, rate);
      const existing = this.map.get(k);
      const taxable = round2(row.taxableAmount * m);
      const totalValue = round2(row.totalItemValue * m);
      const qty = row.quantity * m;
      if (existing) {
        existing.descriptions.push(row.description);
        existing.qty += qty;
        existing.totalValue += totalValue;
        existing.taxable += taxable;
        existing.igst += round2(row.igstAmount * m);
        existing.cgst += round2(row.cgstAmount * m);
        existing.sgst += round2(row.sgstAmount * m);
      } else {
        this.map.set(k, {
          hsn,
          descriptions: [row.description],
          uqc,
          rate,
          qty,
          totalValue,
          taxable,
          igst: round2(row.igstAmount * m),
          cgst: round2(row.cgstAmount * m),
          sgst: round2(row.sgstAmount * m),
        });
      }
    }
  }

  toRows(): Gstr1HsnRow[] {
    const rows: Gstr1HsnRow[] = [];
    for (const agg of this.map.values()) {
      rows.push({
        hsn: agg.hsn,
        description: hsnDescriptionForGstr(agg.descriptions),
        uqc: agg.uqc,
        totalQuantity: round2(agg.qty),
        totalValue: round2(agg.totalValue),
        rate: agg.rate,
        taxableValue: round2(agg.taxable),
        integratedTax: round2(agg.igst),
        centralTax: round2(agg.cgst),
        stateUtTax: round2(agg.sgst),
        cess: 0,
      });
    }
    rows.sort((a, b) => a.hsn.localeCompare(b.hsn) || a.rate - b.rate);
    return rows;
  }
}

export function hsnTableShell(title: string): { title: string; columns: string[]; rows: Gstr1HsnRow[] } {
  return { title, columns: [...HSN_COLUMNS], rows: [] };
}

export { EXEMP_DESCRIPTIONS };