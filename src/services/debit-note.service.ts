import { PoolClient } from 'pg';
import { db } from '../database/connection';
import { debitNoteDAO } from '../dao/debit-note.dao';
import { debitNoteLineDAO } from '../dao/debit-note-line.dao';
import { invoiceDispatchDAO } from '../dao/invoice-dispatch.dao';
import { godownDAO } from '../dao/godown.dao';
import { getDispatchLineEligibility } from './credit-note-eligibility';
import { invoiceNumberSequenceDAO } from '../dao/invoice-number-sequence.dao';
import { financialYearFromDate, indiaCalendarYmd, toCalendarYmd } from '../constants/financial-year';
import {
  DEBIT_NOTE_COUPON_LINE_DESCRIPTION,
  DEBIT_NOTE_COUPON_REDEMPTION_REASON,
  DEBIT_NOTE_SOURCE_DISTRIBUTOR_COUPON,
} from '../constants/debit-note';
import {
  INVOICE_DOCUMENT_TYPE_DN,
  buildInvoiceSeriesKey,
  formatDebitNoteDocumentNumber,
  invoiceStateAlphaFromGstin,
} from '../constants/invoice-number-series';
import { isInterStateSupply, normalizeBuyerGstin } from '../constants/gst-state-codes';
import { BadRequestError, NotFoundError, ValidationError } from '../utils/errors';
import {
  computeValueCreditFinancials,
  roundCreditMoney,
  sumLineFinancials,
  type CreditNoteLineFinancials,
} from './credit-note-financials';
import type {
  CreateDebitNoteRequest,
  DebitNoteListFilters,
  UpdateDebitNoteRequest,
} from '../models/debit-note.model';
import type { DebitNoteType } from '../constants/debit-note';
import type { CreateDebitNoteLineDTO } from '../models/debit-note-line.model';
import type { InvoiceDispatch } from '../models/invoice-dispatch.model';

function todayYmd(): string {
  return indiaCalendarYmd();
}

function toYmd(value: Date | string | null | undefined): string | null {
  return toCalendarYmd(value);
}

function num(value: unknown, fallback = 0): number {
  const n = parseFloat(String(value ?? ''));
  return Number.isFinite(n) ? n : fallback;
}

export type AutoCouponDebitLineInput = {
  coupon_id: string;
  redemption_id: string;
  serial_number: string;
  code: string;
  taxable_amount: number;
};

export class DebitNoteService {
  private resolveFinancialYear(date?: string | Date | null): string {
    const source = date != null && String(date).trim() !== '' ? date : new Date();
    return financialYearFromDate(source).label;
  }

  private async loadConfirmedSalesDispatch(invoiceDispatchId: string): Promise<InvoiceDispatch> {
    const dispatch = await invoiceDispatchDAO.findById(invoiceDispatchId);
    if (!dispatch) throw new NotFoundError('Invoice dispatch not found');
    if (dispatch.status !== 'confirmed') {
      throw new BadRequestError('Debit note requires a confirmed sales invoice');
    }
    if (dispatch.to_godown_id) {
      throw new BadRequestError('Godown transfer invoices cannot have debit notes');
    }
    return dispatch;
  }

  private async allocateDebitNoteNumber(
    dispatch: InvoiceDispatch,
    financialYear: string,
    client: PoolClient
  ): Promise<{ debitNoteNumber: string; serialNumber: number }> {
    const godown = await godownDAO.findById(dispatch.godown_id);
    if (!godown) throw new NotFoundError('Godown not found');
    const gstin = (godown.gst_number || '').trim();
    if (!gstin || gstin.length < 2) {
      throw new BadRequestError('Godown GST number is required to generate debit note number');
    }
    const stateAlpha = invoiceStateAlphaFromGstin(gstin);
    const seriesKey = buildInvoiceSeriesKey(stateAlpha, financialYear, INVOICE_DOCUMENT_TYPE_DN);
    const sequence = await invoiceNumberSequenceDAO.allocateNext(
      seriesKey,
      financialYear,
      stateAlpha,
      INVOICE_DOCUMENT_TYPE_DN,
      client
    );
    return {
      debitNoteNumber: formatDebitNoteDocumentNumber({
        stateAlpha,
        financialYearLabel: financialYear,
        sequence,
      }),
      serialNumber: sequence,
    };
  }

  private buildCouponLines(
    debitNoteId: string,
    lines: AutoCouponDebitLineInput[]
  ): CreateDebitNoteLineDTO[] {
    return lines.map((line) => {
      const taxable = roundCreditMoney(line.taxable_amount);
      if (!(taxable > 0)) throw new ValidationError('Coupon line amount must be positive');
      return {
        debit_note_id: debitNoteId,
        line_kind: 'coupon',
        description: DEBIT_NOTE_COUPON_LINE_DESCRIPTION,
        coupon_id: line.coupon_id,
        redemption_id: line.redemption_id,
        serial_number: line.serial_number,
        code: line.code,
        taxable_amount: taxable,
        cgst_amount: 0,
        sgst_amount: 0,
        igst_amount: 0,
        final_amount: taxable,
      };
    });
  }

  private totalsFromLines(lines: CreateDebitNoteLineDTO[]) {
    const fin = lines.map((l) => ({
      taxable_amount: l.taxable_amount,
      cgst_amount: l.cgst_amount,
      sgst_amount: l.sgst_amount,
      igst_amount: l.igst_amount,
      final_amount: l.final_amount,
      gst_percent: l.gst_percent ?? 0,
      discount_value: 0,
      discount_type: 'percentage' as const,
      rate: l.rate ?? 0,
    })) as CreditNoteLineFinancials[];
    const sum = sumLineFinancials(fin);
    return {
      taxable_amount: sum.taxable_amount,
      cgst_amount: sum.cgst_amount,
      sgst_amount: sum.sgst_amount,
      igst_amount: sum.igst_amount,
      total_debit_amount: sum.total_credit_amount,
    };
  }

  /**
   * Auto-create and post coupon DN for one invoice after distributor bulk redeem (idempotent per BULK + invoice).
   */
  async createAndPostCouponRedemptionDebitNote(
    input: {
      invoice_dispatch_id: string;
      bulk_payment_reference: string;
      debit_note_date: string;
      lines: AutoCouponDebitLineInput[];
    },
    userId: string | undefined,
    client: PoolClient
  ): Promise<{ id: string; debit_note_number: string; total_debit_amount: number }> {
    if (input.lines.length === 0) {
      throw new ValidationError('Coupon debit note requires at least one line');
    }

    const existing = await debitNoteDAO.findByBulkReferenceAndInvoice(
      input.bulk_payment_reference,
      input.invoice_dispatch_id,
      client
    );
    if (existing) {
      return {
        id: existing.id,
        debit_note_number: existing.debit_note_number,
        total_debit_amount: num(existing.total_debit_amount),
      };
    }

    const dispatch = await this.loadConfirmedSalesDispatch(input.invoice_dispatch_id);
    const financialYear = this.resolveFinancialYear(input.debit_note_date);
    const allocated = await this.allocateDebitNoteNumber(dispatch, financialYear, client);

    const placeholderId = '00000000-0000-0000-0000-000000000000';
    const builtLines = this.buildCouponLines(placeholderId, input.lines);
    const totals = this.totalsFromLines(builtLines);

    const header = await debitNoteDAO.create(
      {
        invoice_dispatch_id: dispatch.id,
        sales_sauda_id: dispatch.sales_sauda_id,
        debit_note_number: allocated.debitNoteNumber,
        debit_note_date: input.debit_note_date,
        financial_year: financialYear,
        serial_number: allocated.serialNumber,
        debit_note_type: 'coupon',
        reason: DEBIT_NOTE_COUPON_REDEMPTION_REASON,
        source_type: DEBIT_NOTE_SOURCE_DISTRIBUTOR_COUPON,
        source_bulk_payment_reference: input.bulk_payment_reference,
        ...totals,
        created_by: userId,
      },
      client
    );

    for (const line of builtLines) {
      await debitNoteLineDAO.create({ ...line, debit_note_id: header.id }, client);
    }

    await debitNoteDAO.markPosted(header.id, userId, client);

    return {
      id: header.id,
      debit_note_number: header.debit_note_number,
      total_debit_amount: totals.total_debit_amount,
    };
  }

  async list(filters: DebitNoteListFilters) {
    return debitNoteDAO.findAll(filters);
  }

  async getById(id: string) {
    const dn = await debitNoteDAO.findById(id);
    if (!dn) throw new NotFoundError('Debit note not found');
    const lines = await debitNoteLineDAO.findByDebitNoteId(id);
    const dispatch = await invoiceDispatchDAO.findById(dn.invoice_dispatch_id);
    return { ...dn, lines, invoice: dispatch };
  }

  private async buildLinesForType(
    dispatch: InvoiceDispatch,
    type: DebitNoteType,
    data: {
      coupon_lines?: CreateDebitNoteRequest['coupon_lines'];
      goods_lines?: CreateDebitNoteRequest['goods_lines'];
    }
  ): Promise<CreateDebitNoteLineDTO[]> {
    if (type === 'coupon') {
      const couponLines = data.coupon_lines ?? [];
      if (couponLines.length === 0) throw new ValidationError('Coupon debit note requires coupon_lines');
      return couponLines.map((line) => {
        const taxable = roundCreditMoney(line.taxable_amount);
        return {
          debit_note_id: '',
          line_kind: 'coupon' as const,
          description: DEBIT_NOTE_COUPON_LINE_DESCRIPTION,
          coupon_id: line.coupon_id ?? null,
          redemption_id: line.redemption_id ?? null,
          serial_number: line.serial_number,
          code: line.code,
          taxable_amount: taxable,
          cgst_amount: 0,
          sgst_amount: 0,
          igst_amount: 0,
          final_amount: taxable,
        };
      });
    }
    if (type === 'other') {
      const goodsLines = data.goods_lines ?? [];
      if (goodsLines.length === 0) throw new ValidationError('Other debit note requires goods_lines');
      const interState = await this.resolveInterState(dispatch);
      const eligibility = await getDispatchLineEligibility(dispatch.id, { interState });
      const builtLines: CreateDebitNoteLineDTO[] = [];
      for (const input of goodsLines) {
        const el = eligibility.get(input.invoice_dispatch_line_id);
        if (!el) throw new ValidationError('Invoice line not found on dispatch');
        const taxableInput = num(input.debit_taxable_input);
        const fin = computeValueCreditFinancials({
          taxableInput,
          remainingValue: Number.MAX_SAFE_INTEGER,
          ctx: el.ctx,
        });
        builtLines.push({
          debit_note_id: '',
          line_kind: 'goods',
          description: input.product_alias?.trim() || el.product_alias,
          invoice_dispatch_line_id: el.invoice_dispatch_line_id,
          product_id: el.product_id,
          product_alias: input.product_alias ?? el.product_alias,
          brand: input.brand ?? null,
          hsn_code: input.hsn_code ?? null,
          quantity: input.quantity ?? null,
          rate: el.ctx.rate,
          gst_percent: el.ctx.gstPercent,
          taxable_amount: fin.taxable_amount,
          cgst_amount: fin.cgst_amount,
          sgst_amount: fin.sgst_amount,
          igst_amount: fin.igst_amount,
          final_amount: fin.final_amount,
        });
      }
      return builtLines;
    }
    throw new ValidationError('Invalid debit note type');
  }

  private linesFromExistingForUpdate(
    existing: Awaited<ReturnType<typeof debitNoteLineDAO.findByDebitNoteId>>
  ): {
    coupon_lines?: CreateDebitNoteRequest['coupon_lines'];
    goods_lines?: CreateDebitNoteRequest['goods_lines'];
  } {
    if (existing.some((l) => l.line_kind === 'coupon')) {
      return {
        coupon_lines: existing
          .filter((l) => l.line_kind === 'coupon')
          .map((l) => ({
            coupon_id: l.coupon_id ?? undefined,
            redemption_id: l.redemption_id ?? undefined,
            serial_number: l.serial_number ?? '',
            code: l.code ?? '',
            taxable_amount: num(l.taxable_amount),
          })),
      };
    }
    return {
      goods_lines: existing
        .filter((l) => l.line_kind === 'goods')
        .map((l) => ({
          invoice_dispatch_line_id: l.invoice_dispatch_line_id!,
          product_alias: l.product_alias,
          brand: l.brand,
          hsn_code: l.hsn_code,
          quantity: l.quantity != null ? num(l.quantity) : undefined,
          debit_taxable_input: num(l.taxable_amount),
        })),
    };
  }

  async create(data: CreateDebitNoteRequest, userId?: string) {
    const dispatch = await this.loadConfirmedSalesDispatch(data.invoice_dispatch_id);
    const debitNoteDate = toYmd(data.debit_note_date) || todayYmd();
    const financialYear = this.resolveFinancialYear(debitNoteDate);
    if (!data.reason?.trim()) throw new ValidationError('Reason is required');

    const builtLines = await this.buildLinesForType(dispatch, data.debit_note_type, data);
    const totals = this.totalsFromLines(builtLines);

    const id = await db.transaction(async (client) => {
      const allocated = await this.allocateDebitNoteNumber(dispatch, financialYear, client);
      const header = await debitNoteDAO.create(
        {
          invoice_dispatch_id: dispatch.id,
          sales_sauda_id: dispatch.sales_sauda_id,
          debit_note_number: allocated.debitNoteNumber,
          debit_note_date: debitNoteDate,
          financial_year: financialYear,
          serial_number: allocated.serialNumber,
          debit_note_type: data.debit_note_type,
          reason: data.reason.trim(),
          ...totals,
          created_by: userId,
        },
        client
      );
      for (const line of builtLines) {
        await debitNoteLineDAO.create({ ...line, debit_note_id: header.id }, client);
      }
      return header.id;
    });

    return this.getById(id);
  }

  async update(id: string, data: UpdateDebitNoteRequest, userId?: string) {
    const existing = await debitNoteDAO.findById(id);
    if (!existing) throw new NotFoundError('Debit note not found');
    if (existing.status === 'cancelled') {
      throw new ValidationError('Cancelled debit notes cannot be edited');
    }
    if (!data.edit_reason?.trim()) {
      throw new ValidationError('Reason for edit is required');
    }

    const dispatch = await this.loadConfirmedSalesDispatch(existing.invoice_dispatch_id);
    const type = data.debit_note_type ?? existing.debit_note_type;
    const debitNoteDate =
      toYmd(data.debit_note_date) || toYmd(existing.debit_note_date) || todayYmd();
    const financialYear = this.resolveFinancialYear(debitNoteDate);
    const reason = (data.reason ?? existing.reason ?? '').trim();
    if (!reason) throw new ValidationError('Reason is required');

    const existingLines = await debitNoteLineDAO.findByDebitNoteId(id);
    const linePayload =
      data.coupon_lines != null || data.goods_lines != null
        ? { coupon_lines: data.coupon_lines, goods_lines: data.goods_lines }
        : this.linesFromExistingForUpdate(existingLines);

    const builtLines = await this.buildLinesForType(dispatch, type, linePayload);
    const totals = this.totalsFromLines(builtLines);

    await db.transaction(async (client) => {
      await debitNoteDAO.updateHeader(
        id,
        {
          debit_note_date: debitNoteDate,
          financial_year: financialYear,
          debit_note_type: type,
          reason,
          ...totals,
          edit_reason: data.edit_reason.trim(),
          updated_by: userId,
        },
        client
      );
      await debitNoteLineDAO.deleteByDebitNoteId(id, client);
      for (const line of builtLines) {
        await debitNoteLineDAO.create({ ...line, debit_note_id: id }, client);
      }
    });

    return this.getById(id);
  }

  async confirm(id: string, userId?: string) {
    const dn = await debitNoteDAO.findById(id);
    if (!dn) throw new NotFoundError('Debit note not found');
    if (dn.status === 'posted') return this.getById(id);
    if (dn.status === 'cancelled') throw new ValidationError('Cannot post a cancelled debit note');
    if (dn.status !== 'draft') throw new ValidationError(`Cannot post debit note in status ${dn.status}`);

    const lines = await debitNoteLineDAO.findByDebitNoteId(id);
    if (lines.length === 0) throw new ValidationError('Debit note has no lines');

    await db.transaction(async (client) => {
      await debitNoteDAO.markPosted(id, userId, client);
    });
    return this.getById(id);
  }

  async cancel(id: string, reason: string, userId?: string) {
    const dn = await debitNoteDAO.findById(id);
    if (!dn) throw new NotFoundError('Debit note not found');
    if (dn.status === 'cancelled') return this.getById(id);
    if (!reason?.trim()) throw new ValidationError('Cancel reason is required');
    await debitNoteDAO.markCancelled(id, userId, reason.trim());
    return this.getById(id);
  }

  private async resolveInterState(dispatch: InvoiceDispatch): Promise<boolean> {
    const godown = await godownDAO.findById(dispatch.godown_id);
    if (!godown) throw new NotFoundError('Godown not found');
    const sellerGstin = normalizeBuyerGstin(godown.gst_number);
    const buyerGstin = normalizeBuyerGstin(dispatch.party_gst_number);
    return isInterStateSupply(sellerGstin, buyerGstin);
  }
}

export const debitNoteService = new DebitNoteService();