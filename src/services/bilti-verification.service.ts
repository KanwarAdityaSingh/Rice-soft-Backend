import { appConfig } from '../config/app.config';
import { inwardSlipPassDAO } from '../dao/inward-slip-pass.dao';
import { scoreAccountHolderNameSimilarity } from './name-similarity.service';
import type { LrExtractionResult } from './lr-extraction.service';
import {
  checkParchiVehicleAgainstInwardSlipPass,
  type ParchiVehicleCheckResult,
} from '../utils/kaanta-parchi-vehicle-check';
import { normalizeVehicleNumber } from '../utils/vehicle-number';
import { vehicleDAO } from '../dao/vehicle.dao';

export interface BiltiVerificationContext {
  inward_slip_pass_id?: string;
  party_name?: string | null;
  vehicle_id?: string | null;
}

export interface BiltiConsignorVerification {
  checked: boolean;
  matches: boolean | null;
  entered_party_name: string | null;
  extracted_consignor_name: string | null;
  similarity_score: number | null;
}

export interface BiltiConsigneeVerification {
  checked: boolean;
  matches: boolean | null;
  expected_consignee_name: string;
  extracted_consignee_name: string | null;
  similarity_score: number | null;
}

export interface BiltiVerification {
  consignor: BiltiConsignorVerification;
  consignee: BiltiConsigneeVerification;
  vehicle: ParchiVehicleCheckResult;
  needs_review: boolean;
}

async function resolveContext(
  input: BiltiVerificationContext
): Promise<BiltiVerificationContext> {
  const merged: BiltiVerificationContext = { ...input };

  if (input.inward_slip_pass_id) {
    const isp = await inwardSlipPassDAO.findById(input.inward_slip_pass_id);
    if (isp) {
      if (merged.party_name == null || merged.party_name === '') {
        merged.party_name = isp.party_name;
      }
      if (!merged.vehicle_id && isp.vehicle_id) {
        merged.vehicle_id = isp.vehicle_id;
      }
    }
  }

  return merged;
}

async function verifyConsignor(
  extraction: LrExtractionResult,
  partyName: string | null | undefined
): Promise<BiltiConsignorVerification> {
  const extracted = extraction.consignor_name;
  const entered = partyName?.trim() || null;
  const threshold = appConfig.openai.purchaseBillPartySimilarityThreshold;

  if (!entered || !extracted) {
    return {
      checked: false,
      matches: null,
      entered_party_name: entered,
      extracted_consignor_name: extracted,
      similarity_score: null,
    };
  }

  const score = await scoreAccountHolderNameSimilarity(extracted, entered);
  const matches = score !== null ? score >= threshold : null;

  return {
    checked: true,
    matches: matches === null ? null : matches,
    entered_party_name: entered,
    extracted_consignor_name: extracted,
    similarity_score: score,
  };
}

async function verifyConsignee(
  extraction: LrExtractionResult
): Promise<BiltiConsigneeVerification> {
  const expected = appConfig.defaultRecipient.name;
  const extracted = extraction.consignee_name;
  const threshold = appConfig.openai.purchaseBillPurchaserSimilarityThreshold;

  if (!extracted) {
    return {
      checked: false,
      matches: null,
      expected_consignee_name: expected,
      extracted_consignee_name: null,
      similarity_score: null,
    };
  }

  const score = await scoreAccountHolderNameSimilarity(expected, extracted);
  const matches = score !== null ? score >= threshold : null;

  return {
    checked: true,
    matches: matches === null ? null : matches,
    expected_consignee_name: expected,
    extracted_consignee_name: extracted,
    similarity_score: score,
  };
}

async function verifyVehicle(
  extraction: LrExtractionResult,
  context: BiltiVerificationContext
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

function buildNeedsReview(verification: Omit<BiltiVerification, 'needs_review'>): boolean {
  if (verification.consignor.matches === false) {
    return true;
  }
  if (verification.consignee.matches === false) {
    return true;
  }
  if (verification.vehicle.mismatch_flagged) {
    return true;
  }
  return false;
}

export async function verifyBiltiExtraction(
  extraction: LrExtractionResult,
  inputContext: BiltiVerificationContext
): Promise<BiltiVerification> {
  const context = await resolveContext(inputContext);

  const [consignor, consignee, vehicle] = await Promise.all([
    verifyConsignor(extraction, context.party_name),
    verifyConsignee(extraction),
    verifyVehicle(extraction, context),
  ]);

  const partial = { consignor, consignee, vehicle };
  return { ...partial, needs_review: buildNeedsReview(partial) };
}

export const biltiVerificationService = {
  verifyBiltiExtraction,
};