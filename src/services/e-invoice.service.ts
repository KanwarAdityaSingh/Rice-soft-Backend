import { eInvoiceDAO } from '../dao/e-invoice.dao';
import { invoiceDispatchDAO } from '../dao/invoice-dispatch.dao';
import { BadRequestError, ConflictError, NotFoundError } from '../utils/errors';
import { mastersIndiaApiService } from './masters-india-api.service';
import {
  buildEInvoicePayload,
  loadSalesDocumentContext,
} from './masters-india-sales-document.service';
import {
  buildCreditNoteEInvoicePayload,
  loadCreditNoteDocumentContext,
} from './masters-india-credit-note-document.service';
import { getCreditNoteComplianceSnapshot } from './credit-note-compliance.service';
import type { EInvoice } from '../models/e-invoice.model';

export type EInvoicePayload = {
  id: string;
  invoice_dispatch_id: string | null;
  credit_note_id: string | null;
  irn: string;
  acknowledgement_number: string | null;
  ack_date: string | null;
  qr_code_content: string | null;
  government_response_payload: Record<string, unknown> | null;
  status: string;
  created_at: string;
  updated_at: string;
};

function mapRow(row: EInvoice): EInvoicePayload {
  return {
    id: row.id,
    invoice_dispatch_id: row.invoice_dispatch_id,
    credit_note_id: row.credit_note_id,
    irn: row.irn,
    acknowledgement_number: row.acknowledgement_number,
    ack_date: row.ack_date?.toISOString() ?? null,
    qr_code_content: row.qr_code_content,
    government_response_payload: row.government_response_payload as Record<string, unknown> | null,
    status: row.status,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

function parseEInvoiceResponse(message: Record<string, unknown>): {
  irn: string;
  acknowledgement_number: string | null;
  ack_date: Date | null;
  qr_code_content: string | null;
} {
  const irn = String(message.Irn || message.irn || '').trim();
  if (!irn) {
    throw new ConflictError('MastersIndia e-invoice response did not include IRN');
  }

  const ackNo = message.AckNo ?? message.ackNo ?? message.acknowledgement_number;
  const ackDtRaw = message.AckDt ?? message.ackDt ?? message.ack_date;
  const qr = message.SignedQRCode ?? message.signed_qr_code ?? message.qr_code;

  return {
    irn,
    acknowledgement_number: ackNo != null ? String(ackNo) : null,
    ack_date: ackDtRaw ? new Date(String(ackDtRaw)) : new Date(),
    qr_code_content: qr != null ? String(qr) : null,
  };
}

export class EInvoiceService {
  async getByInvoiceDispatchId(invoiceDispatchId: string): Promise<EInvoicePayload | null> {
    const existing = await eInvoiceDAO.findByInvoiceDispatchId(invoiceDispatchId);
    if (!existing) return null;
    return mapRow(existing);
  }

  async getByCreditNoteId(creditNoteId: string): Promise<EInvoicePayload | null> {
    const existing = await eInvoiceDAO.findByCreditNoteId(creditNoteId);
    if (!existing) return null;
    return mapRow(existing);
  }

  async generateForDispatch(invoiceDispatchId: string): Promise<EInvoicePayload> {
    const dispatch = await invoiceDispatchDAO.findById(invoiceDispatchId);
    if (!dispatch) throw new NotFoundError('Invoice dispatch not found');
    if (dispatch.status !== 'confirmed') {
      throw new ConflictError('Invoice dispatch must be confirmed before generating e-invoice');
    }

    const existing = await eInvoiceDAO.findByInvoiceDispatchId(invoiceDispatchId);
    if (existing) {
      return mapRow(existing);
    }

    const ctx = await loadSalesDocumentContext(invoiceDispatchId);
    const requestPayload = buildEInvoicePayload(ctx);
    const responseMessage = await mastersIndiaApiService.generateEInvoice(requestPayload);
    const parsed = parseEInvoiceResponse(responseMessage);

    const created = await eInvoiceDAO.create({
      invoice_dispatch_id: invoiceDispatchId,
      irn: parsed.irn,
      acknowledgement_number: parsed.acknowledgement_number ?? undefined,
      ack_date: parsed.ack_date ?? undefined,
      qr_code_content: parsed.qr_code_content ?? undefined,
      government_response_payload: {
        request: requestPayload,
        response: responseMessage,
      },
      status: 'generated',
    });

    return mapRow(created);
  }

  async generateForCreditNote(creditNoteId: string): Promise<EInvoicePayload> {
    const compliance = await getCreditNoteComplianceSnapshot(creditNoteId);
    if (!compliance.e_invoice.eligible) {
      throw new BadRequestError(
        compliance.e_invoice.reason || 'Credit note is not eligible for e-invoice'
      );
    }

    const existing = await eInvoiceDAO.findByCreditNoteId(creditNoteId);
    if (existing) {
      return mapRow(existing);
    }

    const ctx = await loadCreditNoteDocumentContext(creditNoteId);
    const requestPayload = buildCreditNoteEInvoicePayload(ctx);
    const responseMessage = await mastersIndiaApiService.generateEInvoice(requestPayload);
    const parsed = parseEInvoiceResponse(responseMessage);

    const created = await eInvoiceDAO.create({
      credit_note_id: creditNoteId,
      irn: parsed.irn,
      acknowledgement_number: parsed.acknowledgement_number ?? undefined,
      ack_date: parsed.ack_date ?? undefined,
      qr_code_content: parsed.qr_code_content ?? undefined,
      government_response_payload: {
        request: requestPayload,
        response: responseMessage,
      },
      status: 'generated',
    });

    return mapRow(created);
  }
}

export const eInvoiceService = new EInvoiceService();