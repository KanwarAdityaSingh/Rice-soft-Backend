import { loadSalesDocumentContext } from '../masters-india-sales-document.service';
import { isB2bBuyer, resolveExempBucket } from './gstr1.classify';
import {
  calendarMonthToReturnMeta,
  findDispatchesForGstr1,
} from './gstr1.dispatch-query';
import {
  emptyExempRows,
  exempRowIndex,
  HsnAggregator,
  hsnTableShell,
} from './gstr1.aggregate';
import type { Gstr1DispatchRow, Gstr1Package } from './gstr1.types';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function parseInvoiceSerial(internal: string): { prefix: string; num: number } | null {
  const trimmed = internal.trim();
  const m = trimmed.match(/^(.*\/)(\d+)$/);
  if (!m) return null;
  return { prefix: m[1]!, num: parseInt(m[2]!, 10) };
}

function compareInvoiceNumbers(a: string, b: string): number {
  const pa = parseInvoiceSerial(a);
  const pb = parseInvoiceSerial(b);
  if (pa && pb) {
    const c = pa.prefix.localeCompare(pb.prefix);
    if (c !== 0) return c;
    return pa.num - pb.num;
  }
  return a.localeCompare(b);
}

function buildDocsRows(rows: Gstr1DispatchRow[]): Gstr1Package['summaries']['docs']['rows'] {
  if (rows.length === 0) {
    return [];
  }
  const sorted = [...rows].sort((a, b) =>
    compareInvoiceNumbers(a.internal_invoice_number, b.internal_invoice_number)
  );
  const cancelled = rows.filter((r) => r.status === 'cancelled').length;
  return [
    {
      natureOfDocument: 'Invoices for outward supply',
      srNoFrom: sorted[0]!.internal_invoice_number,
      srNoTo: sorted[sorted.length - 1]!.internal_invoice_number,
      totalNumber: rows.length,
      cancelled,
    },
  ];
}

export async function buildGstr1Package(
  sellerGstin: string,
  calendarMonth: string
): Promise<Gstr1Package> {
  const gstin = sellerGstin.trim().toUpperCase();
  const warnings: string[] = [];
  const dispatchRows = await findDispatchesForGstr1(gstin, calendarMonth);
  const { returnMonth, returnYearFy } = calendarMonthToReturnMeta(calendarMonth);

  const exempRows = emptyExempRows();
  const hsnB2b = new HsnAggregator();
  const hsnB2c = new HsnAggregator();
  let confirmedCount = 0;

  const confirmedIds = dispatchRows.filter((d) => d.status === 'confirmed').map((d) => d.id);

  for (const id of confirmedIds) {
    try {
      const ctx = await loadSalesDocumentContext(id);
      if (ctx.sellerGstin !== gstin) {
        warnings.push(
          `Dispatch ${ctx.documentNumber}: seller GSTIN ${ctx.sellerGstin} does not match filter ${gstin}; skipped`
        );
        continue;
      }

      confirmedCount += 1;
      const bucket = resolveExempBucket(ctx);
      const idx = exempRowIndex(bucket);
      if (idx < 0) {
        warnings.push(`Dispatch ${ctx.documentNumber}: could not classify exemp bucket`);
        continue;
      }

      let exemptTotal = 0;
      let taxableGstTotal = 0;
      for (const line of ctx.itemRows) {
        if (line.gstPercent === 0) {
          exemptTotal += line.totalItemValue;
        } else {
          taxableGstTotal += line.totalItemValue;
        }
      }
      exemptTotal = round2(exemptTotal);
      taxableGstTotal = round2(taxableGstTotal);

      if (taxableGstTotal > 0 && exemptTotal > 0) {
        warnings.push(
          `Dispatch ${ctx.documentNumber}: mixed 0% and taxable lines — exemp uses 0% lines only (${exemptTotal})`
        );
      }
      if (exemptTotal > 0) {
        exempRows[idx]!.exempted = round2(exempRows[idx]!.exempted + exemptTotal);
      }

      if (isB2bBuyer(ctx)) {
        hsnB2b.addFromContext(ctx, true);
      } else {
        hsnB2c.addFromContext(ctx, false);
      }

      if (taxableGstTotal > 0 && ctx.totals.cgst + ctx.totals.sgst + ctx.totals.igst === 0) {
        warnings.push(`Dispatch ${ctx.documentNumber}: taxable lines but zero tax in context`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      warnings.push(`Dispatch ${id}: skipped — ${msg}`);
    }
  }

  if (dispatchRows.length === 0) {
    warnings.push(`No outward bills of supply found for ${gstin} in ${calendarMonth}`);
  }

  return {
    meta: {
      gstin,
      calendarMonth,
      returnMonth,
      returnYearFy,
      confirmedDispatchCount: confirmedCount,
      documentCount: dispatchRows.length,
    },
    summaries: {
      exemp: {
        title: 'Summary For Nil rated, exempted and non GST outward supplies (8)',
        rows: exempRows,
      },
      hsnB2b: {
        ...hsnTableShell('Summary For HSN(12)'),
        rows: hsnB2b.toRows(),
      },
      hsnB2c: {
        ...hsnTableShell('Summary For HSN(12)'),
        rows: hsnB2c.toRows(),
      },
      docs: {
        title: 'Summary of documents issued during the tax period (13)',
        rows: buildDocsRows(dispatchRows),
      },
    },
    warnings,
  };
}