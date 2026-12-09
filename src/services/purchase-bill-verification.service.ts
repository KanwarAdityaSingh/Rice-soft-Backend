import { appConfig } from '../config/app.config';
import { inwardSlipPassDAO } from '../dao/inward-slip-pass.dao';
import { inwardSlipPassSaudaDAO } from '../dao/inward-slip-pass-sauda.dao';
import { saudaDAO } from '../dao/sauda.dao';
import { transporterDAO } from '../dao/transporter.dao';
import { vehicleDAO } from '../dao/vehicle.dao';
import {
  scoreAccountHolderNameSimilarity,
  scoreBusinessAddressSimilarity,
} from './name-similarity.service';
import {
  checkParchiVehicleAgainstInwardSlipPass,
  type ParchiVehicleCheckResult,
} from '../utils/kaanta-parchi-vehicle-check';
import { normalizeVehicleNumber } from '../utils/vehicle-number';
import type {
  PurchaseBillExtraction,
  PurchaseBillRateUnit,
} from './purchase-bill-extraction.service';

const SAUDA_RATE_TOLERANCE = 1;

export interface PurchaseBillVerificationContext {
  inward_slip_pass_id?: string;
  party_name?: string | null;
  vehicle_id?: string | null;
  transporter_id?: string | null;
  sauda_ids?: string[];
}

export interface PurchaseBillPurchaserVerification {
  checked: boolean;
  matches: boolean | null;
  expected_name: string;
  expected_gstin: string;
  extracted_name: string | null;
  extracted_gstin: string | null;
  gstin_matches: boolean | null;
  similarity_score: number | null;
}

export interface PurchaseBillPurchaserAddressVerification {
  checked: boolean;
  matches: boolean | null;
  expected_address: string;
  extracted_address: string | null;
  similarity_score: number | null;
}

export interface PurchaseBillPartyVerification {
  checked: boolean;
  matches: boolean | null;
  entered_party_name: string | null;
  extracted_seller_name: string | null;
  similarity_score: number | null;
}

export interface PurchaseBillTransporterVerification {
  checked: boolean;
  matches: boolean | null;
  entered_transporter_name: string | null;
  extracted_transporter_name: string | null;
  similarity_score: number | null;
}

export interface PurchaseBillSaudaRateVerification {
  checked: boolean;
  matches: boolean | null;
  extracted_rate_per_quintal: number | null;
  extracted_rate_unit: PurchaseBillRateUnit | null;
  sauda_rates: { sauda_id: string; rate: number }[];
}

export interface PurchaseBillVerification {
  purchaser: PurchaseBillPurchaserVerification;
  purchaser_address: PurchaseBillPurchaserAddressVerification;
  party: PurchaseBillPartyVerification;
  vehicle: ParchiVehicleCheckResult;
  transporter: PurchaseBillTransporterVerification;
  sauda_rate: PurchaseBillSaudaRateVerification;
  needs_review: boolean;
}

function normalizeRateToPerQuintal(
  rate: number,
  rateUnit: PurchaseBillRateUnit | null,
  bagWeightKg: number | null
): number | null {
  if (!rateUnit || rateUnit === 'unknown') {
    return null;
  }
  if (rateUnit === 'per_quintal') {
    return Math.round(rate * 100) / 100;
  }
  if (rateUnit === 'per_kg') {
    return Math.round(rate * 100 * 100) / 100;
  }
  if (rateUnit === 'per_bag') {
    if (!bagWeightKg || bagWeightKg <= 0) {
      return null;
    }
    return Math.round(((rate * 100) / bagWeightKg) * 100) / 100;
  }
  return null;
}

async function resolveVerificationContext(
  input: PurchaseBillVerificationContext
): Promise<PurchaseBillVerificationContext> {
  const merged: PurchaseBillVerificationContext = { ...input };

  if (input.inward_slip_pass_id) {
    const isp = await inwardSlipPassDAO.findById(input.inward_slip_pass_id);
    if (isp) {
      if (merged.party_name == null || merged.party_name === '') {
        merged.party_name = isp.party_name;
      }
      if (!merged.vehicle_id && isp.vehicle_id) {
        merged.vehicle_id = isp.vehicle_id;
      }
      if (!merged.transporter_id && isp.transporter_id) {
        merged.transporter_id = isp.transporter_id;
      }
      if (!merged.sauda_ids || merged.sauda_ids.length === 0) {
        merged.sauda_ids = await inwardSlipPassSaudaDAO.getLinkedSaudaIds(input.inward_slip_pass_id);
      }
    }
  }

  return merged;
}

async function verifyPurchaser(
  extraction: PurchaseBillExtraction
): Promise<PurchaseBillPurchaserVerification> {
  const expectedName = appConfig.defaultRecipient.name;
  const expectedGstin = appConfig.defaultRecipient.gstin;
  const threshold = appConfig.openai.purchaseBillPurchaserSimilarityThreshold;

  const extractedName = extraction.purchaser_name;
  const extractedGstin = extraction.purchaser_gstin;

  const normalizeGstin = (g: string) => g.replace(/\s/g, '').toUpperCase();
  const gstinMatches =
    extractedGstin && expectedGstin
      ? normalizeGstin(extractedGstin) === normalizeGstin(expectedGstin)
      : null;

  if (gstinMatches === true) {
    return {
      checked: true,
      matches: true,
      expected_name: expectedName,
      expected_gstin: expectedGstin,
      extracted_name: extractedName,
      extracted_gstin: extractedGstin,
      gstin_matches: true,
      similarity_score: null,
    };
  }

  if (!extractedName) {
    return {
      checked: false,
      matches: null,
      expected_name: expectedName,
      expected_gstin: expectedGstin,
      extracted_name: null,
      extracted_gstin: extractedGstin,
      gstin_matches: gstinMatches,
      similarity_score: null,
    };
  }

  const score = await scoreAccountHolderNameSimilarity(expectedName, extractedName);
  const matches = score !== null ? score >= threshold : null;

  return {
    checked: true,
    matches: matches === null ? null : matches,
    expected_name: expectedName,
    expected_gstin: expectedGstin,
    extracted_name: extractedName,
    extracted_gstin: extractedGstin,
    gstin_matches: gstinMatches,
    similarity_score: score,
  };
}

async function verifyPurchaserAddress(
  extraction: PurchaseBillExtraction
): Promise<PurchaseBillPurchaserAddressVerification> {
  const expectedAddress = appConfig.defaultRecipient.address;
  const extractedAddress = extraction.purchaser_address;
  const threshold = appConfig.openai.purchaseBillAddressSimilarityThreshold;

  if (!extractedAddress) {
    return {
      checked: false,
      matches: null,
      expected_address: expectedAddress,
      extracted_address: null,
      similarity_score: null,
    };
  }

  const score = await scoreBusinessAddressSimilarity(expectedAddress, extractedAddress);
  const matches = score !== null ? score >= threshold : null;

  return {
    checked: true,
    matches: matches === null ? null : matches,
    expected_address: expectedAddress,
    extracted_address: extractedAddress,
    similarity_score: score,
  };
}

async function verifyParty(
  extraction: PurchaseBillExtraction,
  enteredPartyName: string | null | undefined
): Promise<PurchaseBillPartyVerification> {
  const extracted = extraction.seller_name;
  const entered = enteredPartyName?.trim() || null;
  const threshold = appConfig.openai.purchaseBillPartySimilarityThreshold;

  if (!entered || !extracted) {
    return {
      checked: false,
      matches: null,
      entered_party_name: entered,
      extracted_seller_name: extracted,
      similarity_score: null,
    };
  }

  const score = await scoreAccountHolderNameSimilarity(extracted, entered);
  const matches = score !== null ? score >= threshold : null;

  return {
    checked: true,
    matches: matches === null ? null : matches,
    entered_party_name: entered,
    extracted_seller_name: extracted,
    similarity_score: score,
  };
}

async function verifyVehicle(
  extraction: PurchaseBillExtraction,
  context: PurchaseBillVerificationContext
): Promise<ParchiVehicleCheckResult> {
  const extracted = extraction.vehicle_number;

  if (context.inward_slip_pass_id) {
    return checkParchiVehicleAgainstInwardSlipPass(extracted, context.inward_slip_pass_id);
  }

  if (!context.vehicle_id) {
    return {
      checked: false,
      isp_vehicle_number: null,
      parchi_vehicle_number: extracted?.trim() || null,
      matches: null,
      mismatch_flagged: false,
    };
  }

  const vehicle = await vehicleDAO.findById(context.vehicle_id);
  const ispVehicleNumber = vehicle?.vehicle_number?.trim() || null;
  const trimmedExtracted = extracted?.trim() || null;

  if (!trimmedExtracted || !ispVehicleNumber) {
    return {
      checked: true,
      isp_vehicle_number: ispVehicleNumber,
      parchi_vehicle_number: trimmedExtracted,
      matches: null,
      mismatch_flagged: false,
    };
  }

  const matches =
    normalizeVehicleNumber(trimmedExtracted) === normalizeVehicleNumber(ispVehicleNumber);

  return {
    checked: true,
    isp_vehicle_number: ispVehicleNumber,
    parchi_vehicle_number: trimmedExtracted,
    matches,
    mismatch_flagged: !matches,
  };
}

async function verifyTransporter(
  extraction: PurchaseBillExtraction,
  transporterId: string | null | undefined
): Promise<PurchaseBillTransporterVerification> {
  const extracted = extraction.transporter_name;
  const threshold = appConfig.openai.purchaseBillPartySimilarityThreshold;

  if (!transporterId) {
    return {
      checked: false,
      matches: null,
      entered_transporter_name: null,
      extracted_transporter_name: extracted,
      similarity_score: null,
    };
  }

  const transporter = await transporterDAO.findById(transporterId);
  const entered = transporter?.business_name?.trim() || null;

  if (!entered || !extracted) {
    return {
      checked: false,
      matches: null,
      entered_transporter_name: entered,
      extracted_transporter_name: extracted,
      similarity_score: null,
    };
  }

  const score = await scoreAccountHolderNameSimilarity(extracted, entered);
  const matches = score !== null ? score >= threshold : null;

  return {
    checked: true,
    matches: matches === null ? null : matches,
    entered_transporter_name: entered,
    extracted_transporter_name: extracted,
    similarity_score: score,
  };
}

async function verifySaudaRate(
  extraction: PurchaseBillExtraction,
  saudaIds: string[] | undefined
): Promise<PurchaseBillSaudaRateVerification> {
  const line = extraction.primary_line;
  const ids = saudaIds ?? [];

  if (!line?.rate || ids.length === 0) {
    return {
      checked: false,
      matches: null,
      extracted_rate_per_quintal: null,
      extracted_rate_unit: line?.rate_unit ?? null,
      sauda_rates: [],
    };
  }

  const saudaRates: { sauda_id: string; rate: number }[] = [];
  let bagWeightKg: number | null = null;

  for (const id of ids) {
    const sauda = await saudaDAO.findById(id);
    if (!sauda) {
      continue;
    }
    const rate = typeof sauda.rate === 'number' ? sauda.rate : parseFloat(String(sauda.rate));
    saudaRates.push({ sauda_id: id, rate });
    if (sauda.bag_weight != null) {
      const bw = parseFloat(String(sauda.bag_weight));
      if (Number.isFinite(bw) && bw > 0) {
        bagWeightKg = bw;
      }
    }
  }

  if (saudaRates.length === 0) {
    return {
      checked: false,
      matches: null,
      extracted_rate_per_quintal: null,
      extracted_rate_unit: line.rate_unit,
      sauda_rates: [],
    };
  }

  const ratePerQtl = normalizeRateToPerQuintal(line.rate, line.rate_unit, bagWeightKg);

  if (ratePerQtl === null) {
    return {
      checked: true,
      matches: null,
      extracted_rate_per_quintal: null,
      extracted_rate_unit: line.rate_unit,
      sauda_rates: saudaRates,
    };
  }

  const matchesAny = saudaRates.some(
    (s) => Math.abs(s.rate - ratePerQtl) <= SAUDA_RATE_TOLERANCE
  );

  return {
    checked: true,
    matches: matchesAny,
    extracted_rate_per_quintal: ratePerQtl,
    extracted_rate_unit: line.rate_unit,
    sauda_rates: saudaRates,
  };
}

function buildNeedsReview(
  extraction: PurchaseBillExtraction,
  verification: Omit<PurchaseBillVerification, 'needs_review'>
): boolean {
  if (!extraction.bill_number || !extraction.bill_date_iso) {
    return true;
  }
  if (verification.purchaser.matches === false) {
    return true;
  }
  if (verification.purchaser_address.matches === false) {
    return true;
  }
  if (verification.party.matches === false) {
    return true;
  }
  if (verification.vehicle.mismatch_flagged) {
    return true;
  }
  if (verification.transporter.matches === false) {
    return true;
  }
  if (verification.sauda_rate.matches === false) {
    return true;
  }
  return false;
}

export async function verifyPurchaseBillExtraction(
  extraction: PurchaseBillExtraction,
  inputContext: PurchaseBillVerificationContext
): Promise<PurchaseBillVerification> {
  const context = await resolveVerificationContext(inputContext);

  const [purchaser, purchaser_address, party, vehicle, transporter, sauda_rate] = await Promise.all([
    verifyPurchaser(extraction),
    verifyPurchaserAddress(extraction),
    verifyParty(extraction, context.party_name),
    verifyVehicle(extraction, context),
    verifyTransporter(extraction, context.transporter_id),
    verifySaudaRate(extraction, context.sauda_ids),
  ]);

  const partial = { purchaser, purchaser_address, party, vehicle, transporter, sauda_rate };
  const needs_review = buildNeedsReview(extraction, partial);

  return { ...partial, needs_review };
}

export const purchaseBillVerificationService = {
  verifyPurchaseBillExtraction,
};