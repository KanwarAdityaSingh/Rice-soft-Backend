import { appConfig } from '../config/app.config';
import { isRegisteredGstin, UNREGISTERED_PARTY_GSTIN } from '../constants/gst-state-codes';
import {
  loadSalesDocumentContext,
  type SalesDocumentContext,
} from './masters-india-sales-document.service';
import type {
  BillOfSupplyExtraction,
  BillOfSupplyExtractionHints,
} from './bill-of-supply-extraction.service';
import {
  scoreAccountHolderNameSimilarity,
  scoreBusinessAddressSimilarity,
} from './name-similarity.service';
import { normalizeVehicleNumber } from '../utils/vehicle-number';
import { resolveGstStateName } from '../constants/gst-state-codes';

export interface ReceivingDocFieldVerification {
  field: string;
  label: string;
  checked: boolean;
  matches: boolean | null;
  expected: string | number | null;
  extracted: string | number | null;
  similarity_score: number | null;
}

export interface ReceivingDocVerification {
  fields: ReceivingDocFieldVerification[];
  match_score: number;
  minimum_required_score: number;
  upload_allowed: boolean;
  line_item_count_expected: number;
  line_item_count_extracted: number | null;
}

export interface BillOfSupplyExpectedSnapshot {
  document_number: string;
  document_date_iso: string | null;
  place_of_supply: string | null;
  seller_name: string;
  seller_gstin: string;
  seller_pan: string | null;
  buyer_name: string;
  buyer_gstin: string;
  invoice_value: number;
  total_quantity_kg: number;
  vehicle_number: string | null;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function normalizeDocumentNumber(value: string | null | undefined): string {
  return (value || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '')
    .replace(/_/g, '/');
}

function panFromGstin(gstin: string): string | null {
  const g = gstin.trim().toUpperCase();
  if (g.length !== 15) return null;
  return g.slice(2, 12);
}

/** BoS legal name when godown master name was stored as GSTIN only. */
function expectedSellerLegalName(ctx: SalesDocumentContext): string {
  const name = (ctx.godown.name || '').trim();
  if (/^[0-9]{2}[A-Z0-9]{13}$/i.test(name)) {
    return appConfig.defaultRecipient.name;
  }
  return name || appConfig.defaultRecipient.name;
}

async function scoreExactOrSimilar(
  expected: string | null,
  extracted: string | null,
  nameThreshold: number
): Promise<{ checked: boolean; matches: boolean | null; score: number | null }> {
  if (!expected?.trim()) {
    return { checked: false, matches: null, score: null };
  }
  if (!extracted?.trim()) {
    return { checked: true, matches: false, score: 0 };
  }
  const e = expected.trim();
  const x = extracted.trim();
  if (e.toUpperCase() === x.toUpperCase()) {
    return { checked: true, matches: true, score: 100 };
  }
  const sim = await scoreAccountHolderNameSimilarity(e, x);
  const score = sim ?? 0;
  return {
    checked: true,
    matches: score >= nameThreshold,
    score,
  };
}

function scoreGstinField(
  field: string,
  label: string,
  expected: string,
  extracted: string | null
): ReceivingDocFieldVerification {
  const e = expected.replace(/\s/g, '').toUpperCase();
  const x = extracted ? extracted.replace(/\s/g, '').toUpperCase() : null;
  if (!x) {
    return {
      field,
      label,
      checked: true,
      matches: false,
      expected: e,
      extracted: null,
      similarity_score: 0,
    };
  }
  const match = e === x;
  const similarity_score =
    e.length === 15 && x.length === 15
      ? Math.round(([...e].filter((ch, i) => x[i] === ch).length / 15) * 100)
      : match
        ? 100
        : 0;

  return {
    field,
    label,
    checked: true,
    matches: match,
    expected: e,
    extracted: x,
    similarity_score: match ? 100 : similarity_score,
  };
}

export function billOfSupplyExtractionHintsFromExpected(
  expected: BillOfSupplyExpectedSnapshot
): BillOfSupplyExtractionHints {
  return {
    document_number: expected.document_number,
    seller_gstin: expected.seller_gstin,
    buyer_gstin: isRegisteredGstin(expected.buyer_gstin) ? expected.buyer_gstin : undefined,
  };
}

function scoreDocumentNumber(
  expected: string,
  extracted: string | null
): ReceivingDocFieldVerification {
  const e = normalizeDocumentNumber(expected);
  const x = extracted ? normalizeDocumentNumber(extracted) : null;
  const match = x !== null && e === x;
  return {
    field: 'document_number',
    label: 'Bill of Supply number',
    checked: true,
    matches: match,
    expected: expected,
    extracted: extracted,
    similarity_score: match ? 100 : x ? 0 : 0,
  };
}

function scoreDate(
  expectedIso: string | null,
  extractedIso: string | null
): ReceivingDocFieldVerification {
  if (!expectedIso) {
    return {
      field: 'document_date',
      label: 'Bill date',
      checked: false,
      matches: null,
      expected: null,
      extracted: extractedIso,
      similarity_score: null,
    };
  }
  const match = Boolean(extractedIso && expectedIso === extractedIso);
  return {
    field: 'document_date',
    label: 'Bill date',
    checked: true,
    matches: match,
    expected: expectedIso,
    extracted: extractedIso,
    similarity_score: match ? 100 : extractedIso ? 0 : 0,
  };
}

function scoreAmount(expected: number, extracted: number | null): ReceivingDocFieldVerification {
  if (extracted === null) {
    return {
      field: 'invoice_value',
      label: 'Invoice amount (₹)',
      checked: true,
      matches: false,
      expected: round2(expected),
      extracted: null,
      similarity_score: 0,
    };
  }
  const diff = Math.abs(round2(expected) - round2(extracted));
  if (diff <= 1) {
    return {
      field: 'invoice_value',
      label: 'Invoice amount (₹)',
      checked: true,
      matches: true,
      expected: round2(expected),
      extracted: round2(extracted),
      similarity_score: 100,
    };
  }
  const rel = expected > 0 ? diff / expected : 1;
  const score = Math.max(0, Math.round(100 - rel * 100));
  return {
    field: 'invoice_value',
    label: 'Invoice amount (₹)',
    checked: true,
    matches: score >= 90,
    expected: round2(expected),
    extracted: round2(extracted),
    similarity_score: score,
  };
}

function scoreQuantity(expected: number, extracted: number | null): ReceivingDocFieldVerification {
  if (expected <= 0) {
    return {
      field: 'total_quantity_kg',
      label: 'Total quantity (kg)',
      checked: false,
      matches: null,
      expected: null,
      extracted: extracted,
      similarity_score: null,
    };
  }
  if (extracted === null) {
    return {
      field: 'total_quantity_kg',
      label: 'Total quantity (kg)',
      checked: true,
      matches: null,
      expected: round2(expected),
      extracted: null,
      similarity_score: null,
    };
  }
  const diff = Math.abs(round2(expected) - round2(extracted));
  const rel = diff / expected;
  const score = Math.max(0, Math.round(100 - rel * 100));
  return {
    field: 'total_quantity_kg',
    label: 'Total quantity (kg)',
    checked: true,
    matches: score >= 85,
    expected: round2(expected),
    extracted: round2(extracted),
    similarity_score: score,
  };
}

function overallMatchScore(fields: ReceivingDocFieldVerification[]): number {
  const scored = fields.filter((f) => f.checked && f.similarity_score != null);
  if (scored.length === 0) return 0;
  const sum = scored.reduce((acc, f) => acc + (f.similarity_score ?? 0), 0);
  return Math.round(sum / scored.length);
}

export function buildExpectedBillSnapshot(ctx: SalesDocumentContext): BillOfSupplyExpectedSnapshot {
  const dispatchDate =
    ctx.dispatch.dispatch_date != null
      ? String(ctx.dispatch.dispatch_date).slice(0, 10)
      : null;

  let totalKg = 0;
  for (const row of ctx.itemRows) {
    if (row.unit === 'KGS') {
      totalKg += row.quantity;
    }
  }

  const buyerDisplay =
    ctx.buyerGstin === UNREGISTERED_PARTY_GSTIN ? 'URP' : ctx.buyerGstin;

  return {
    document_number: ctx.documentNumber,
    document_date_iso: dispatchDate,
    place_of_supply: resolveGstStateName(ctx.shipToAddress?.state, ctx.buyerGstin),
    seller_name: expectedSellerLegalName(ctx),
    seller_gstin: ctx.sellerGstin,
    seller_pan: panFromGstin(ctx.sellerGstin),
    buyer_name: ctx.dispatch.party_name ?? ctx.salesParty.business_name,
    buyer_gstin: buyerDisplay,
    invoice_value: ctx.totals.invoiceValue,
    total_quantity_kg: round2(totalKg),
    vehicle_number: ctx.vehicleNumber,
  };
}

export async function verifyReceivingDocAgainstDispatch(
  invoiceDispatchId: string,
  extraction: BillOfSupplyExtraction
): Promise<{
  expected: BillOfSupplyExpectedSnapshot;
  verification: ReceivingDocVerification;
}> {
  const ctx = await loadSalesDocumentContext(invoiceDispatchId);
  const expected = buildExpectedBillSnapshot(ctx);
  const nameThreshold = appConfig.openai.purchaseBillPartySimilarityThreshold;
  const minScore = appConfig.openai.receivingDocMatchThreshold;

  const fields: ReceivingDocFieldVerification[] = [];

  fields.push(scoreDocumentNumber(expected.document_number, extraction.document_number));
  fields.push(scoreDate(expected.document_date_iso, extraction.document_date_iso));

  fields.push(
    scoreGstinField('seller_gstin', 'Seller GSTIN', expected.seller_gstin, extraction.seller_gstin)
  );

  if (isRegisteredGstin(expected.buyer_gstin)) {
    fields.push(
      scoreGstinField('buyer_gstin', 'Buyer GSTIN', expected.buyer_gstin, extraction.buyer_gstin)
    );
  }

  const buyerName = await scoreExactOrSimilar(
    expected.buyer_name,
    extraction.buyer_name,
    nameThreshold
  );
  fields.push({
    field: 'buyer_name',
    label: 'Buyer name',
    checked: buyerName.checked,
    matches: buyerName.matches,
    expected: expected.buyer_name,
    extracted: extraction.buyer_name,
    similarity_score: buyerName.score,
  });

  fields.push(scoreAmount(expected.invoice_value, extraction.invoice_value));
  fields.push(scoreQuantity(expected.total_quantity_kg, extraction.total_quantity_kg));

  if (expected.vehicle_number && extraction.vehicle_number) {
    const e = normalizeVehicleNumber(expected.vehicle_number);
    const x = normalizeVehicleNumber(extraction.vehicle_number);
    const match = e === x;
    fields.push({
      field: 'vehicle_number',
      label: 'Vehicle number',
      checked: true,
      matches: match,
      expected: expected.vehicle_number,
      extracted: extraction.vehicle_number,
      similarity_score: match ? 100 : 0,
    });
  }

  if (expected.place_of_supply && extraction.place_of_supply) {
    const placeSim =
      (await scoreAccountHolderNameSimilarity(
        expected.place_of_supply,
        extraction.place_of_supply
      )) ?? 0;
    fields.push({
      field: 'place_of_supply',
      label: 'Place of supply',
      checked: true,
      matches: placeSim >= nameThreshold,
      expected: expected.place_of_supply,
      extracted: extraction.place_of_supply,
      similarity_score: placeSim,
    });
  }

  if (extraction.buyer_address && ctx.billToAddress) {
    const addrExpected = [
      ctx.billToAddress.street,
      ctx.billToAddress.city,
      ctx.billToAddress.state,
      ctx.billToAddress.pincode,
    ]
      .filter(Boolean)
      .join(', ');
    const addrSim =
      (await scoreBusinessAddressSimilarity(addrExpected, extraction.buyer_address)) ?? 0;
    const addrThreshold = appConfig.openai.purchaseBillAddressSimilarityThreshold;
    fields.push({
      field: 'buyer_address',
      label: 'Buyer address',
      checked: true,
      matches: addrSim >= addrThreshold,
      expected: addrExpected,
      extracted: extraction.buyer_address,
      similarity_score: addrSim,
    });
  }

  const match_score = overallMatchScore(fields);
  const upload_allowed = match_score >= minScore;

  const verification: ReceivingDocVerification = {
    fields,
    match_score,
    minimum_required_score: minScore,
    upload_allowed,
    line_item_count_expected: ctx.itemRows.length,
    line_item_count_extracted: extraction.line_items?.length ?? null,
  };

  return { expected, verification };
}

export const receivingDocVerificationService = {
  buildExpectedBillSnapshot,
  verifyReceivingDocAgainstDispatch,
};