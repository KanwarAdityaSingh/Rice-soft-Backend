import { isRegisteredGstin } from '../constants/gst-state-codes';
import {
  isQuantityReturnType,
  isValueOnlyType,
  type CreditNoteMaterialCondition,
  type CreditNoteStatus,
  type CreditNoteType,
} from '../constants/credit-note';

export type ComplianceGate = {
  eligible: boolean;
  reason: string | null;
};

export type CreditNoteComplianceSnapshot = {
  credit_note_id: string;
  status: CreditNoteStatus;
  credit_note_type: CreditNoteType;
  material_condition: CreditNoteMaterialCondition | null;
  total_credit_amount: number;
  buyer_gstin_registered: boolean;
  original_invoice_has_irn: boolean;
  e_invoice: ComplianceGate;
  e_way_bill: ComplianceGate;
};

function num(value: unknown): number {
  const n = parseFloat(String(value ?? ''));
  return Number.isFinite(n) ? n : 0;
}

/** E-invoice CRN eligibility (posted B2B/B2C with positive credit). */
export function evaluateCreditNoteEInvoiceEligibility(input: {
  status: CreditNoteStatus;
  total_credit_amount: unknown;
  dispatch_confirmed: boolean;
  buyer_gstin: string | null;
  original_invoice_has_irn: boolean;
}): ComplianceGate {
  if (input.status !== 'posted') {
    return { eligible: false, reason: 'Credit note must be posted before generating e-invoice (CRN)' };
  }
  if (!input.dispatch_confirmed) {
    return { eligible: false, reason: 'Original invoice dispatch must be confirmed' };
  }
  if (num(input.total_credit_amount) <= 0) {
    return { eligible: false, reason: 'Credit note has no credit amount to register' };
  }
  if (isRegisteredGstin(input.buyer_gstin) && !input.original_invoice_has_irn) {
    return {
      eligible: false,
      reason:
        'Generate e-invoice (IRN) on the original sales invoice before creating a B2B credit note IRN',
    };
  }
  return { eligible: true, reason: null };
}

/** Inward e-way for physical sales returns only (MI docs: inward + Credit Note). */
export function evaluateCreditNoteEWayBillEligibility(input: {
  status: CreditNoteStatus;
  credit_note_type: CreditNoteType;
  material_condition: CreditNoteMaterialCondition | null;
  total_credit_amount: unknown;
  dispatch_confirmed: boolean;
  e_invoice_gate: ComplianceGate;
}): ComplianceGate {
  if (!input.e_invoice_gate.eligible) {
    return {
      eligible: false,
      reason: input.e_invoice_gate.reason || 'E-invoice prerequisites not met',
    };
  }
  if (input.status !== 'posted') {
    return { eligible: false, reason: 'Credit note must be posted before generating e-way bill' };
  }
  if (!input.dispatch_confirmed) {
    return { eligible: false, reason: 'Original invoice dispatch must be confirmed' };
  }
  if (num(input.total_credit_amount) <= 0) {
    return { eligible: false, reason: 'Credit note has no value for e-way bill' };
  }
  if (isValueOnlyType(input.credit_note_type)) {
    return {
      eligible: false,
      reason: 'E-way bill is not applicable for value-only credit notes (rate difference, discount, other)',
    };
  }
  if (input.credit_note_type === 'short_quantity') {
    return {
      eligible: false,
      reason: 'E-way bill is not applicable for short-quantity credits (no inward movement)',
    };
  }
  if (!isQuantityReturnType(input.credit_note_type)) {
    return { eligible: false, reason: 'E-way bill is only for quantity-return credit notes' };
  }
  if (input.material_condition === 'destroy') {
    return {
      eligible: false,
      reason: 'E-way bill is not applicable when material is destroyed (no godown receipt)',
    };
  }
  return { eligible: true, reason: null };
}