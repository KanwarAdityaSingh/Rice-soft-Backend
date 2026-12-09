import type {
  InwardSlipPass,
  InwardSlipPassResponse,
  PurchaseBillAnalysisSnapshot,
} from '../models/inward-slip-pass.model';

function parsePurchaseBillAnalysis(
  raw: unknown
): PurchaseBillAnalysisSnapshot | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  if (typeof raw === 'object') {
    return raw as PurchaseBillAnalysisSnapshot;
  }
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw) as PurchaseBillAnalysisSnapshot;
    } catch {
      return null;
    }
  }
  return null;
}

export function buildInwardSlipPassResponse(
  pass: InwardSlipPass,
  saudaIds: string[]
): InwardSlipPassResponse {
  const analysis = parsePurchaseBillAnalysis(pass.purchase_bill_analysis);
  const needsReview =
    pass.purchase_bill_needs_review ??
    (analysis?.needs_review === true ? true : analysis?.needs_review === false ? false : null);

  return {
    id: pass.id,
    godown_id: pass.godown_id,
    sauda_ids: saudaIds,
    slip_number: pass.slip_number,
    date: pass.date.toISOString().split('T')[0],
    vehicle_id: pass.vehicle_id,
    party_name: pass.party_name,
    party_address: pass.party_address,
    party_gst_number: pass.party_gst_number,
    party_pan_number: pass.party_pan_number,
    transporter_id: pass.transporter_id,
    transportation_cost: pass.transportation_cost
      ? parseFloat(pass.transportation_cost.toString())
      : null,
    status: pass.status,
    other_bills: pass.other_bills,
    bill_pdf_url: pass.bill_pdf_url,
    bill_number: pass.bill_number,
    bill_date: pass.bill_date ? pass.bill_date.toISOString().split('T')[0] : null,
    bilti_image_url: pass.bilti_image_url,
    bilti_pdf_url: pass.bilti_pdf_url,
    eway_bill_number: pass.eway_bill_number,
    eway_bill_url: pass.eway_bill_url,
    notes: pass.notes,
    created_at: pass.created_at.toISOString(),
    updated_at: pass.updated_at.toISOString(),
    purchase_bill_needs_review: needsReview,
    purchase_bill_verification: analysis?.verification ?? null,
    purchase_bill_analysis: analysis,
  };
}