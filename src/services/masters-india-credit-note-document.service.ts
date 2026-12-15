import { appConfig } from '../config/app.config';
import {
  gstStateCodeFromGstin,
  isInterStateSupply,
  isRegisteredGstin,
  normalizeBuyerGstin,
  resolveGstStateCode,
  resolveGstStateName,
  UNREGISTERED_PARTY_GSTIN,
} from '../constants/gst-state-codes';
import { isValueOnlyType } from '../constants/credit-note';
import { creditNoteDAO } from '../dao/credit-note.dao';
import { creditNoteLineDAO } from '../dao/credit-note-line.dao';
import { eInvoiceDAO } from '../dao/e-invoice.dao';
import { godownDAO } from '../dao/godown.dao';
import { invoiceDispatchDAO } from '../dao/invoice-dispatch.dao';
import { invoiceDispatchLineDAO } from '../dao/invoice-dispatch-line.dao';
import { inwardSlipLotDAO } from '../dao/inward-slip-lot.dao';
import { productDAO } from '../dao/product.dao';
import { salesPartyDAO } from '../dao/sales-party.dao';
import { salesSaudaDAO } from '../dao/sales-sauda.dao';
import { transporterDAO } from '../dao/transporter.dao';
import type { CreditNote } from '../models/credit-note.model';
import type { CreditNoteLine } from '../models/credit-note-line.model';
import type { Address } from '../models/vendor.model';
import { LOT_SALE_HSN_CODE } from '../constants/sales-lot-sale';
import { BadRequestError, ConflictError, NotFoundError } from '../utils/errors';
import { roundToNearestRupee } from '../utils/money';
import {
  formatMastersIndiaDocumentDate,
  mastersIndiaAddressParts,
  pickMastersIndiaAddress,
} from './masters-india-sales-document.service';

export type CreditNoteDocumentItemRow = {
  description: string;
  hsn: string;
  quantity: number;
  unit: string;
  unitPrice: number;
  grossAmount: number;
  discountAmount: number;
  taxableAmount: number;
  gstPercent: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  totalItemValue: number;
};

export type CreditNoteDocumentContext = {
  creditNote: CreditNote;
  lines: CreditNoteLine[];
  dispatch: NonNullable<Awaited<ReturnType<typeof invoiceDispatchDAO.findById>>>;
  dispatchGodown: NonNullable<Awaited<ReturnType<typeof godownDAO.findById>>>;
  receivingGodown: NonNullable<Awaited<ReturnType<typeof godownDAO.findById>>>;
  salesParty: NonNullable<Awaited<ReturnType<typeof salesPartyDAO.findById>>>;
  shipFromAddress: Address;
  billToAddress: Address;
  shipToAddress: Address;
  receivingGodownAddress: Address;
  sellerGstin: string;
  buyerGstin: string;
  interState: boolean;
  documentNumber: string;
  documentDate: string;
  originalInvoiceNumber: string;
  originalInvoiceDate: string;
  originalIrn: string | null;
  totals: {
    taxable: number;
    cgst: number;
    sgst: number;
    igst: number;
    creditValueBeforeRoundOff: number;
    roundOff: number;
    creditValue: number;
  };
  itemRows: CreditNoteDocumentItemRow[];
  transporter: Awaited<ReturnType<typeof transporterDAO.findById>> | null;
  vehicleNumber: string | null;
};

function normalizeAddress(value: unknown): Address | null {
  if (!value || typeof value !== 'object') return null;
  const addr = value as Partial<Address>;
  if (!addr.street && !addr.city && !addr.state && !addr.pincode) return null;
  return {
    street: String(addr.street || ''),
    city: String(addr.city || ''),
    state: String(addr.state || ''),
    pincode: String(addr.pincode || ''),
    country: String(addr.country || 'India'),
  };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function num(value: unknown, fallback = 0): number {
  const n = parseFloat(String(value ?? ''));
  return Number.isFinite(n) ? n : fallback;
}

function assertHeaderMatchesLines(cn: CreditNote, lines: CreditNoteLine[]): void {
  const sumTaxable = round2(lines.reduce((s, l) => s + num(l.taxable_amount), 0));
  const sumCgst = round2(lines.reduce((s, l) => s + num(l.cgst_amount), 0));
  const sumSgst = round2(lines.reduce((s, l) => s + num(l.sgst_amount), 0));
  const sumIgst = round2(lines.reduce((s, l) => s + num(l.igst_amount), 0));
  const sumFinal = round2(lines.reduce((s, l) => s + num(l.final_amount), 0));
  const eps = 0.02;
  if (Math.abs(sumTaxable - num(cn.taxable_amount)) > eps) {
    throw new ConflictError('Credit note taxable amount does not match line totals');
  }
  if (Math.abs(sumCgst - num(cn.cgst_amount)) > eps) {
    throw new ConflictError('Credit note CGST does not match line totals');
  }
  if (Math.abs(sumSgst - num(cn.sgst_amount)) > eps) {
    throw new ConflictError('Credit note SGST does not match line totals');
  }
  if (Math.abs(sumIgst - num(cn.igst_amount)) > eps) {
    throw new ConflictError('Credit note IGST does not match line totals');
  }
  if (Math.abs(sumFinal - num(cn.total_credit_amount)) > 0.5) {
    throw new ConflictError('Credit note total does not match sum of line amounts');
  }
}

export async function loadCreditNoteDocumentContext(
  creditNoteId: string,
  overrides?: { vehicle_number?: string; transporter_id?: string }
): Promise<CreditNoteDocumentContext> {
  const creditNote = await creditNoteDAO.findById(creditNoteId);
  if (!creditNote) throw new NotFoundError('Credit note not found');
  if (creditNote.status !== 'posted') {
    throw new ConflictError('Credit note must be posted before government document generation');
  }

  const lines = await creditNoteLineDAO.findByCreditNoteId(creditNoteId);
  if (lines.length === 0) {
    throw new BadRequestError('Credit note has no lines');
  }
  assertHeaderMatchesLines(creditNote, lines);

  const dispatch = await invoiceDispatchDAO.findById(creditNote.invoice_dispatch_id);
  if (!dispatch) throw new NotFoundError('Invoice dispatch not found');
  if (dispatch.status !== 'confirmed') {
    throw new ConflictError('Original invoice dispatch must be confirmed');
  }

  const dispatchGodown = await godownDAO.findById(dispatch.godown_id);
  if (!dispatchGodown) throw new NotFoundError('Dispatch godown not found');

  const targetGodownId = creditNote.receiving_godown_id ?? dispatch.godown_id;
  const receivingGodown = await godownDAO.findById(targetGodownId);
  if (!receivingGodown) throw new NotFoundError('Receiving godown not found');

  const sauda = await salesSaudaDAO.findById(dispatch.sales_sauda_id);
  if (!sauda) throw new NotFoundError('Sales sauda not found');

  const salesParty = await salesPartyDAO.findById(sauda.sales_party_id);
  if (!salesParty) throw new NotFoundError('Sales party not found');

  const originalEInvoice = await eInvoiceDAO.findByInvoiceDispatchId(dispatch.id);

  const sellerGstin =
    (dispatchGodown.gst_number || appConfig.apis.mastersIndia.sellerGstin || '').trim().toUpperCase();
  const buyerGstin = normalizeBuyerGstin(
    dispatch.party_gst_number || salesParty.business_details?.gst_number
  );
  if (!sellerGstin || sellerGstin.length !== 15) {
    throw new BadRequestError('Seller GSTIN is required on godown (or MASTERS_INDIA_SELLER_GSTIN)');
  }

  const interState = isInterStateSupply(sellerGstin, buyerGstin);
  const partyAddress = normalizeAddress(salesParty.address);
  const shipFromAddress = pickMastersIndiaAddress(dispatchGodown.address);
  if (!shipFromAddress) {
    throw new BadRequestError('Godown address with pincode is required for e-invoice / e-way bill');
  }
  const billToAddress = pickMastersIndiaAddress(sauda.billing_address, partyAddress);
  if (!billToAddress) {
    throw new BadRequestError(
      'Billing address is required (set on sales sauda or sales party) for e-invoice / e-way bill'
    );
  }
  const shipToAddress = pickMastersIndiaAddress(
    sauda.delivery_address,
    sauda.billing_address,
    partyAddress
  );
  if (!shipToAddress) {
    throw new BadRequestError(
      'Delivery address is required (set on sales sauda or sales party) for e-invoice / e-way bill'
    );
  }
  const receivingGodownAddress = pickMastersIndiaAddress(receivingGodown.address);
  if (!receivingGodownAddress) {
    throw new BadRequestError('Receiving godown address with pincode is required for return e-way bill');
  }

  const dispatchLines = await invoiceDispatchLineDAO.findByInvoiceDispatchId(dispatch.id);
  const dispatchLineById = new Map(dispatchLines.map((l) => [l.id, l]));

  const fallbackHsn = appConfig.apis.mastersIndia.defaultHsnCode;
  const itemRows: CreditNoteDocumentItemRow[] = [];

  for (const line of lines) {
    const dispatchLine = dispatchLineById.get(line.invoice_dispatch_line_id);
    const isLot = Boolean(dispatchLine?.lot_id);
    const product =
      line.product_id || dispatchLine?.product_id
        ? await productDAO.findById(line.product_id || dispatchLine!.product_id!)
        : null;

    const alias =
      (line.product_alias != null && String(line.product_alias).trim()) ||
      (dispatchLine?.product_alias != null && String(dispatchLine.product_alias).trim()) ||
      '';
    const lot = dispatchLine?.lot_id ? await inwardSlipLotDAO.findById(dispatchLine.lot_id) : null;
    const description = isLot
      ? `Lot ${lot?.lot_number ?? dispatchLine?.lot_id ?? ''}`.trim()
      : alias || product?.name || 'Rice product';

    const productHsn = product?.hsn_code?.trim() || '';
    const lineHsn = line.hsn_code?.trim() || '';
    const hsn = isLot ? LOT_SALE_HSN_CODE : lineHsn || productHsn || fallbackHsn;
    if (!hsn) {
      throw new BadRequestError(
        `HSN code is required${product?.name ? ` for "${product.name}"` : ''} on credit note line`
      );
    }

    const qty =
      isValueOnlyType(creditNote.credit_note_type) && num(line.quantity_credited) === 0
        ? 0
        : Math.max(0, num(line.quantity_credited) || num(line.quantity_returned));
    const unit = dispatchLine?.quantity_unit === 'packets' ? 'PCS' : 'KGS';
    const unitPrice = num(line.rate) || num(line.original_rate) || 0;
    const taxableAmount = num(line.taxable_amount);
    const cgstAmount = num(line.cgst_amount);
    const sgstAmount = num(line.sgst_amount);
    const igstAmount = num(line.igst_amount);
    const totalItemValue = num(line.final_amount);
    const gstPercent = num(line.gst_percent);
    const grossAmount = round2(qty > 0 && unitPrice > 0 ? qty * unitPrice : taxableAmount);
    const discountAmount = round2(Math.max(0, grossAmount - taxableAmount));

    itemRows.push({
      description,
      hsn,
      quantity: qty,
      unit,
      unitPrice: qty > 0 ? round2(taxableAmount / qty) : unitPrice,
      grossAmount,
      discountAmount,
      taxableAmount,
      gstPercent,
      cgstAmount,
      sgstAmount,
      igstAmount,
      totalItemValue,
    });
  }

  const creditValueBeforeRoundOff = round2(num(creditNote.total_credit_amount));
  const creditValueRounded = roundToNearestRupee(creditValueBeforeRoundOff);
  const roundOff = round2(creditValueRounded - creditValueBeforeRoundOff);

  const transporterId = overrides?.transporter_id || dispatch.transporter_id || null;
  const transporter = transporterId ? await transporterDAO.findById(transporterId) : null;
  const vehicleNumber = overrides?.vehicle_number?.trim().toUpperCase() || null;

  return {
    creditNote,
    lines,
    dispatch,
    dispatchGodown,
    receivingGodown,
    salesParty,
    shipFromAddress,
    billToAddress,
    shipToAddress,
    receivingGodownAddress,
    sellerGstin,
    buyerGstin,
    interState,
    documentNumber: creditNote.credit_note_number,
    documentDate: formatMastersIndiaDocumentDate(creditNote.credit_note_date),
    originalInvoiceNumber: dispatch.internal_invoice_number,
    originalInvoiceDate: formatMastersIndiaDocumentDate(dispatch.dispatch_date),
    originalIrn: originalEInvoice?.irn?.trim() || null,
    totals: {
      taxable: round2(num(creditNote.taxable_amount)),
      cgst: round2(num(creditNote.cgst_amount)),
      sgst: round2(num(creditNote.sgst_amount)),
      igst: round2(num(creditNote.igst_amount)),
      creditValueBeforeRoundOff,
      roundOff,
      creditValue: creditValueRounded,
    },
    itemRows,
    transporter,
    vehicleNumber,
  };
}

/** CRN payload per Masters India Generate IRN (document_type CRN + preceding_document_details). */
export function buildCreditNoteEInvoicePayload(ctx: CreditNoteDocumentContext): Record<string, unknown> {
  const sellerAddr = mastersIndiaAddressParts(ctx.shipFromAddress);
  const buyerAddr = mastersIndiaAddressParts(ctx.billToAddress);
  const shipAddr = mastersIndiaAddressParts(ctx.shipToAddress);
  const dispatchAddr = mastersIndiaAddressParts(ctx.shipFromAddress);

  const precedingRef = ctx.originalIrn || ctx.originalInvoiceNumber;
  const referenceDetails: Record<string, unknown> = {
    invoice_remarks: ctx.creditNote.reason?.trim() || 'Sales credit note',
    preceding_document_details: [
      {
        reference_of_original_invoice: ctx.originalInvoiceNumber,
        preceding_invoice_date: ctx.originalInvoiceDate,
        other_reference: precedingRef,
      },
    ],
  };

  const buyerStateCode = resolveGstStateCode(
    buyerAddr.stateName,
    isRegisteredGstin(ctx.buyerGstin) ? ctx.buyerGstin : null
  );
  const sellerStateCode = resolveGstStateCode(sellerAddr.stateName, ctx.sellerGstin);

  return {
    user_gstin: ctx.sellerGstin,
    data_source: 'erp',
    transaction_details: {
      supply_type: isRegisteredGstin(ctx.buyerGstin) ? 'B2B' : 'B2C',
      charge_type: 'N',
      igst_on_intra: ctx.interState ? 'N' : 'N',
      ecommerce_gstin: '',
    },
    document_details: {
      document_type: 'CRN',
      document_number: ctx.documentNumber,
      document_date: ctx.documentDate,
    },
    seller_details: {
      gstin: ctx.sellerGstin,
      legal_name: ctx.dispatchGodown.name,
      address1: sellerAddr.address1,
      address2: sellerAddr.address2,
      location: sellerAddr.place,
      pincode: sellerAddr.pincode,
      state_code: sellerStateCode,
      email: appConfig.apis.mastersIndia.notificationEmail,
    },
    buyer_details: {
      gstin: ctx.buyerGstin || UNREGISTERED_PARTY_GSTIN,
      legal_name: ctx.salesParty.business_name,
      place_of_supply: isRegisteredGstin(ctx.buyerGstin)
        ? gstStateCodeFromGstin(ctx.buyerGstin)
        : resolveGstStateCode(buyerAddr.stateName, null),
      address1: buyerAddr.address1,
      address2: buyerAddr.address2,
      location: buyerAddr.place,
      pincode: buyerAddr.pincode,
      state_code: buyerStateCode,
      phone_number:
        (ctx.salesParty.contact_persons?.[0]?.phones?.[0] || '').replace(/\D/g, '').slice(-10) ||
        undefined,
    },
    dispatch_details: {
      company_name: ctx.dispatchGodown.name,
      address1: dispatchAddr.address1,
      address2: dispatchAddr.address2,
      location: dispatchAddr.place,
      pincode: dispatchAddr.pincode,
      state_code: sellerStateCode,
    },
    ship_details: {
      gstin: ctx.buyerGstin || UNREGISTERED_PARTY_GSTIN,
      legal_name: ctx.salesParty.business_name,
      address1: shipAddr.address1,
      address2: shipAddr.address2,
      location: shipAddr.place,
      pincode: shipAddr.pincode,
      state_code: buyerStateCode,
    },
    reference_details: referenceDetails,
    value_details: {
      total_assessable_value: ctx.totals.taxable,
      total_cgst_value: ctx.totals.cgst,
      total_sgst_value: ctx.totals.sgst,
      total_igst_value: ctx.totals.igst,
      round_off_amount: ctx.totals.roundOff,
      total_invoice_value: ctx.totals.creditValue,
    },
    item_list: ctx.itemRows.map((item, index) => ({
      item_serial_number: String(index + 1),
      product_description: item.description,
      is_service: 'N',
      hsn_code: item.hsn,
      quantity: item.quantity,
      unit: item.unit,
      unit_price: item.unitPrice,
      total_amount: item.grossAmount,
      discount: item.discountAmount,
      assessable_value: item.taxableAmount,
      gst_rate: item.gstPercent,
      cgst_amount: item.cgstAmount,
      sgst_amount: item.sgstAmount,
      igst_amount: item.igstAmount,
      total_item_value: item.totalItemValue,
    })),
  };
}

/** Inward e-way for sales return (buyer → receiving godown). */
export function buildCreditNoteEWayBillPayload(
  ctx: CreditNoteDocumentContext,
  distanceKm: number | null
): Record<string, unknown> {
  const buyerAddr = mastersIndiaAddressParts(ctx.shipToAddress);
  const godownAddr = mastersIndiaAddressParts(ctx.receivingGodownAddress);

  const payload: Record<string, unknown> = {
    userGstin: ctx.sellerGstin,
    supply_type: 'Inward',
    sub_supply_type: 'Sales Return',
    sub_supply_description: 'Sales return against credit note',
    document_type: 'Credit Note',
    document_number: ctx.documentNumber,
    document_date: ctx.documentDate,
    gstin_of_consignor: ctx.buyerGstin || UNREGISTERED_PARTY_GSTIN,
    legal_name_of_consignor: ctx.salesParty.business_name,
    address1_of_consignor: buyerAddr.address1,
    address2_of_consignor: buyerAddr.address2,
    place_of_consignor: buyerAddr.place,
    pincode_of_consignor: Number(buyerAddr.pincode) || buyerAddr.pincode,
    state_of_consignor: resolveGstStateName(
      buyerAddr.stateName,
      isRegisteredGstin(ctx.buyerGstin) ? ctx.buyerGstin : null
    ),
    actual_from_state_name: resolveGstStateName(
      buyerAddr.stateName,
      isRegisteredGstin(ctx.buyerGstin) ? ctx.buyerGstin : null
    ),
    gstin_of_consignee: ctx.sellerGstin,
    legal_name_of_consignee: ctx.receivingGodown.name,
    address1_of_consignee: godownAddr.address1,
    address2_of_consignee: godownAddr.address2,
    place_of_consignee: godownAddr.place,
    pincode_of_consignee: Number(godownAddr.pincode) || godownAddr.pincode,
    state_of_supply: resolveGstStateName(godownAddr.stateName, ctx.sellerGstin),
    actual_to_state_name: resolveGstStateName(godownAddr.stateName, ctx.sellerGstin),
    transaction_type: 2,
    other_value: ctx.totals.roundOff,
    total_invoice_value: ctx.totals.creditValue,
    taxable_amount: ctx.totals.taxable,
    cgst_amount: ctx.totals.cgst,
    sgst_amount: ctx.totals.sgst,
    igst_amount: ctx.totals.igst,
    cess_amount: 0,
    cess_nonadvol_value: 0,
    transportation_mode: 'Road',
    transporter_document_date: ctx.documentDate,
    transportation_distance: distanceKm != null ? String(distanceKm) : '',
    vehicle_number: ctx.vehicleNumber,
    vehicle_type: 'Regular',
    generate_status: 1,
    data_source: 'erp',
    eway_bill_status: 'ABC',
    user_ref: ctx.creditNote.id,
    location_code: 'RICEOPS',
    auto_print: 'Y',
    email: appConfig.apis.mastersIndia.notificationEmail,
    itemList: ctx.itemRows
      .filter((item) => item.quantity > 0 || item.taxableAmount > 0)
      .map((item) => ({
        product_name: item.description,
        product_description: item.description,
        hsn_code: item.hsn,
        unit_of_product: item.unit,
        cgst_rate: ctx.interState ? 0 : item.gstPercent / 2,
        sgst_rate: ctx.interState ? 0 : item.gstPercent / 2,
        igst_rate: ctx.interState ? item.gstPercent : 0,
        quantity: item.quantity,
        taxable_amount: item.taxableAmount,
      })),
  };

  const transporterGstin = ctx.transporter?.gst_number?.trim();
  if (transporterGstin && transporterGstin.toUpperCase() !== 'NA') {
    payload.transporter_id = transporterGstin;
  }
  if (ctx.transporter?.business_name) {
    payload.transporter_name = ctx.transporter.business_name;
  }

  return payload;
}