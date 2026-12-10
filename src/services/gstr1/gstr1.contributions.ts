import { appConfig } from '../../config/app.config';
import { productDAO } from '../../dao/product.dao';
import { creditNoteDAO } from '../../dao/credit-note.dao';
import { creditNoteLineDAO } from '../../dao/credit-note-line.dao';
import { invoiceDispatchLineDAO } from '../../dao/invoice-dispatch-line.dao';
import type { SalesDocumentContext } from '../masters-india-sales-document.service';
import { loadSalesDocumentContext } from '../masters-india-sales-document.service';
import { NotFoundError } from '../../utils/errors';

export interface Gstr1LineItem {
  description: string;
  hsn: string;
  unit: string;
  quantity: number;
  taxableAmount: number;
  gstPercent: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  totalItemValue: number;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function num(value: unknown): number {
  if (value == null || value === '') return 0;
  const n = typeof value === 'number' ? value : parseFloat(String(value));
  return Number.isFinite(n) ? n : 0;
}

export function lineItemsFromSalesContext(ctx: SalesDocumentContext): Gstr1LineItem[] {
  return ctx.itemRows.map((row) => ({
    description: row.description,
    hsn: row.hsn,
    unit: row.unit,
    quantity: row.quantity,
    taxableAmount: round2(row.taxableAmount),
    gstPercent: round2(row.gstPercent),
    cgstAmount: round2(row.cgstAmount),
    sgstAmount: round2(row.sgstAmount),
    igstAmount: round2(row.igstAmount),
    totalItemValue: round2(row.totalItemValue),
  }));
}

export type Gstr1CreditNoteContribution = {
  creditNoteId: string;
  creditNoteNumber: string;
  creditNoteDate: string | null;
  invoiceDispatchId: string;
  internalInvoiceNumber: string;
  salesContext: SalesDocumentContext;
  lines: Gstr1LineItem[];
  exemptTotal: number;
  taxableGstTotal: number;
  creditTotal: number;
};

export async function loadGstr1CreditNoteContribution(
  creditNoteId: string
): Promise<Gstr1CreditNoteContribution> {
  const cn = await creditNoteDAO.findById(creditNoteId);
  if (!cn) throw new NotFoundError('Credit note not found');

  const cnLines = await creditNoteLineDAO.findByCreditNoteId(creditNoteId);
  const dispatchLines = await invoiceDispatchLineDAO.findByInvoiceDispatchId(cn.invoice_dispatch_id);
  const dispatchLineById = new Map(dispatchLines.map((l) => [l.id, l]));

  const productIds = [
    ...new Set(cnLines.map((l) => l.product_id).filter((id): id is string => Boolean(id))),
  ];
  const products = await Promise.all(productIds.map((id) => productDAO.findById(id)));
  const productById = new Map(
    products.filter((p): p is NonNullable<typeof p> => Boolean(p)).map((p) => [p.id, p])
  );

  const salesContext = await loadSalesDocumentContext(cn.invoice_dispatch_id);
  const fallbackHsn = appConfig.apis.mastersIndia.defaultHsnCode;

  const lines: Gstr1LineItem[] = [];
  let exemptTotal = 0;
  let taxableGstTotal = 0;

  for (const line of cnLines) {
    const dispatchLine = dispatchLineById.get(line.invoice_dispatch_line_id);
    const product = line.product_id ? productById.get(line.product_id) : undefined;
    const hsn = (line.hsn_code || product?.hsn_code || fallbackHsn).trim() || fallbackHsn;
    const description =
      (line.product_alias || product?.name || 'Line').trim().slice(0, 200) || 'Line';
    const unit = dispatchLine?.quantity_unit === 'packets' ? 'PCS' : 'KGS';
    const qty = num(line.quantity_credited) || num(line.quantity_returned);
    const gstPercent = round2(num(line.gst_percent));
    const taxableAmount = round2(num(line.taxable_amount));
    const cgstAmount = round2(num(line.cgst_amount));
    const sgstAmount = round2(num(line.sgst_amount));
    const igstAmount = round2(num(line.igst_amount));
    const totalItemValue = round2(num(line.final_amount));

    lines.push({
      description,
      hsn,
      unit,
      quantity: qty,
      taxableAmount,
      gstPercent,
      cgstAmount,
      sgstAmount,
      igstAmount,
      totalItemValue,
    });

    if (gstPercent === 0) {
      exemptTotal += totalItemValue;
    } else {
      taxableGstTotal += totalItemValue;
    }
  }

  exemptTotal = round2(exemptTotal);
  taxableGstTotal = round2(taxableGstTotal);

  const creditNoteDate =
    cn.credit_note_date == null
      ? null
      : typeof cn.credit_note_date === 'string'
        ? cn.credit_note_date.slice(0, 10)
        : cn.credit_note_date.toISOString().slice(0, 10);

  return {
    creditNoteId: cn.id,
    creditNoteNumber: cn.credit_note_number,
    creditNoteDate,
    invoiceDispatchId: cn.invoice_dispatch_id,
    internalInvoiceNumber: salesContext.documentNumber,
    salesContext,
    lines,
    exemptTotal,
    taxableGstTotal,
    creditTotal: round2(num(cn.total_credit_amount)),
  };
}

export function summarizeLineItems(lines: Gstr1LineItem[]): {
  exemptTotal: number;
  taxableGstTotal: number;
} {
  let exemptTotal = 0;
  let taxableGstTotal = 0;
  for (const line of lines) {
    if (line.gstPercent === 0) {
      exemptTotal += line.totalItemValue;
    } else {
      taxableGstTotal += line.totalItemValue;
    }
  }
  return { exemptTotal: round2(exemptTotal), taxableGstTotal: round2(taxableGstTotal) };
}