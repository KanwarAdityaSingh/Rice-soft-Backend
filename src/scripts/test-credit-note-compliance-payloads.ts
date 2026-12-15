/**
 * Credit note e-invoice / e-way policy + payload shape (no HTTP, no Masters India).
 *
 *   npx ts-node src/scripts/test-credit-note-compliance-payloads.ts
 */
import {
  evaluateCreditNoteEInvoiceEligibility,
  evaluateCreditNoteEWayBillEligibility,
} from '../services/credit-note-compliance.policy';
import {
  buildCreditNoteEInvoicePayload,
  buildCreditNoteEWayBillPayload,
  type CreditNoteDocumentContext,
} from '../services/masters-india-credit-note-document.service';
import type { CreditNote } from '../models/credit-note.model';

function assert(name: string, cond: boolean, detail?: string) {
  if (!cond) {
    throw new Error(`${name}${detail ? `: ${detail}` : ''}`);
  }
  console.log(`  ✓ ${name}${detail ? ` — ${detail}` : ''}`);
}

function baseCtx(overrides?: Partial<CreditNoteDocumentContext>): CreditNoteDocumentContext {
  const creditNote = {
    id: 'cn-uuid',
    credit_note_number: 'A/HR/CN/26-27/1',
    credit_note_date: '2026-05-10',
    credit_note_type: 'sales_return_partial',
    reason: 'Return',
    status: 'posted',
    taxable_amount: 1000,
    cgst_amount: 90,
    sgst_amount: 90,
    igst_amount: 0,
    total_credit_amount: 1180,
    material_condition: 'saleable',
    receiving_godown_id: null,
  } as CreditNote;

  return {
    creditNote,
    lines: [],
    dispatch: { id: 'd1', internal_invoice_number: 'A/HR/B/26-27/10' } as CreditNoteDocumentContext['dispatch'],
    dispatchGodown: { id: 'g1', name: 'Main Godown', gst_number: '06AAAAA0000A1Z5' } as CreditNoteDocumentContext['dispatchGodown'],
    receivingGodown: { id: 'g1', name: 'Main Godown', gst_number: '06AAAAA0000A1Z5' } as CreditNoteDocumentContext['receivingGodown'],
    salesParty: {
      id: 'p1',
      business_name: 'Buyer Co',
      contact_persons: [],
    } as unknown as CreditNoteDocumentContext['salesParty'],
    shipFromAddress: {
      street: 'Godown St',
      city: 'Panipat',
      state: 'Haryana',
      pincode: '132103',
      country: 'India',
    },
    billToAddress: {
      street: 'Buyer St',
      city: 'Delhi',
      state: 'Delhi',
      pincode: '110001',
      country: 'India',
    },
    shipToAddress: {
      street: 'Buyer St',
      city: 'Delhi',
      state: 'Delhi',
      pincode: '110001',
      country: 'India',
    },
    receivingGodownAddress: {
      street: 'Godown St',
      city: 'Panipat',
      state: 'Haryana',
      pincode: '132103',
      country: 'India',
    },
    sellerGstin: '06AAAAA0000A1Z5',
    buyerGstin: '07AAAAA0000A1Z6',
    interState: true,
    documentNumber: creditNote.credit_note_number,
    documentDate: '10/05/2026',
    originalInvoiceNumber: 'A/HR/B/26-27/10',
    originalInvoiceDate: '01/05/2026',
    originalIrn: 'abc123irn',
    totals: {
      taxable: 1000,
      cgst: 0,
      sgst: 0,
      igst: 180,
      creditValueBeforeRoundOff: 1180,
      roundOff: 0,
      creditValue: 1180,
    },
    itemRows: [
      {
        description: 'Basmati',
        hsn: '100630',
        quantity: 100,
        unit: 'KGS',
        unitPrice: 10,
        grossAmount: 1000,
        discountAmount: 0,
        taxableAmount: 1000,
        gstPercent: 18,
        cgstAmount: 0,
        sgstAmount: 0,
        igstAmount: 180,
        totalItemValue: 1180,
      },
    ],
    transporter: null,
    vehicleNumber: 'HR12AB1234',
    ...overrides,
  };
}

function runPolicyTests() {
  console.log('\nPolicy');
  const b2bGate = evaluateCreditNoteEInvoiceEligibility({
    status: 'posted',
    total_credit_amount: 100,
    dispatch_confirmed: true,
    buyer_gstin: '07AAAAA0000A1Z6',
    original_invoice_has_irn: false,
  });
  assert('B2B blocked without original IRN', !b2bGate.eligible);

  const b2bOk = evaluateCreditNoteEInvoiceEligibility({
    status: 'posted',
    total_credit_amount: 100,
    dispatch_confirmed: true,
    buyer_gstin: '07AAAAA0000A1Z6',
    original_invoice_has_irn: true,
  });
  assert('B2B allowed with original IRN', b2bOk.eligible);

  const ewayReturn = evaluateCreditNoteEWayBillEligibility({
    status: 'posted',
    credit_note_type: 'sales_return_partial',
    material_condition: 'saleable',
    total_credit_amount: 100,
    dispatch_confirmed: true,
    e_invoice_gate: b2bOk,
  });
  assert('E-way allowed for partial return', ewayReturn.eligible);

  const ewayRate = evaluateCreditNoteEWayBillEligibility({
    status: 'posted',
    credit_note_type: 'rate_difference',
    material_condition: null,
    total_credit_amount: 100,
    dispatch_confirmed: true,
    e_invoice_gate: b2bOk,
  });
  assert('E-way blocked for rate difference', !ewayRate.eligible);
}

function runPayloadTests() {
  console.log('\nPayloads');
  const ctx = baseCtx();
  const einv = buildCreditNoteEInvoicePayload(ctx);
  const doc = einv.document_details as { document_type: string };
  assert('CRN document type', doc.document_type === 'CRN');
  const ref = einv.reference_details as {
    preceding_document_details: Array<Record<string, string>>;
  };
  assert(
    'Preceding invoice number',
    ref.preceding_document_details[0].reference_of_original_invoice === ctx.originalInvoiceNumber
  );
  assert('data_source erp', einv.data_source === 'erp');

  const ewb = buildCreditNoteEWayBillPayload(ctx, 120);
  assert('Inward supply', String(ewb.supply_type).toLowerCase() === 'inward');
  assert('Credit Note doc type', ewb.document_type === 'Credit Note');
  assert('Consignee is seller GSTIN', ewb.gstin_of_consignee === ctx.sellerGstin);
}

function main() {
  console.log('Credit note compliance + MI payload tests');
  runPolicyTests();
  runPayloadTests();
  console.log('\nAll passed.');
}

main();