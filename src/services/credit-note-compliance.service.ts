import { isRegisteredGstin, normalizeBuyerGstin } from '../constants/gst-state-codes';
import { creditNoteDAO } from '../dao/credit-note.dao';
import { eInvoiceDAO } from '../dao/e-invoice.dao';
import { invoiceDispatchDAO } from '../dao/invoice-dispatch.dao';
import { salesPartyDAO } from '../dao/sales-party.dao';
import { salesSaudaDAO } from '../dao/sales-sauda.dao';
import { NotFoundError } from '../utils/errors';
import {
  evaluateCreditNoteEInvoiceEligibility,
  evaluateCreditNoteEWayBillEligibility,
  type CreditNoteComplianceSnapshot,
} from './credit-note-compliance.policy';

export async function getCreditNoteComplianceSnapshot(
  creditNoteId: string
): Promise<CreditNoteComplianceSnapshot> {
  const cn = await creditNoteDAO.findById(creditNoteId);
  if (!cn) throw new NotFoundError('Credit note not found');

  const dispatch = await invoiceDispatchDAO.findById(cn.invoice_dispatch_id);
  const sauda = dispatch ? await salesSaudaDAO.findById(dispatch.sales_sauda_id) : null;
  const party = sauda ? await salesPartyDAO.findById(sauda.sales_party_id) : null;
  const buyerGstin = normalizeBuyerGstin(
    dispatch?.party_gst_number || party?.business_details?.gst_number || null
  );

  const originalEInvoice = dispatch
    ? await eInvoiceDAO.findByInvoiceDispatchId(dispatch.id)
    : null;

  const eInvoiceGate = evaluateCreditNoteEInvoiceEligibility({
    status: cn.status,
    total_credit_amount: cn.total_credit_amount,
    dispatch_confirmed: dispatch?.status === 'confirmed',
    buyer_gstin: buyerGstin,
    original_invoice_has_irn: Boolean(originalEInvoice?.irn),
  });

  const eWayGate = evaluateCreditNoteEWayBillEligibility({
    status: cn.status,
    credit_note_type: cn.credit_note_type,
    material_condition: cn.material_condition,
    total_credit_amount: cn.total_credit_amount,
    dispatch_confirmed: dispatch?.status === 'confirmed',
    e_invoice_gate: eInvoiceGate,
  });

  return {
    credit_note_id: cn.id,
    status: cn.status,
    credit_note_type: cn.credit_note_type,
    material_condition: cn.material_condition,
    total_credit_amount: parseFloat(String(cn.total_credit_amount)),
    buyer_gstin_registered: isRegisteredGstin(buyerGstin),
    original_invoice_has_irn: Boolean(originalEInvoice?.irn),
    e_invoice: eInvoiceGate,
    e_way_bill: eWayGate,
  };
}