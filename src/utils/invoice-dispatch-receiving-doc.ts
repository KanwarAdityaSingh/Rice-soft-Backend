import type { ReceivingDocAnalysisSnapshot } from '../models/receiving-doc-analysis.model';
import type { ReceivingDocVerification } from '../services/receiving-doc-verification.service';

export function parseReceivingDocAnalysis(
  value: unknown
): ReceivingDocAnalysisSnapshot | null {
  if (!value || typeof value !== 'object') return null;
  return JSON.parse(JSON.stringify(value)) as ReceivingDocAnalysisSnapshot;
}

export function receivingDocVerificationFromDispatch(dispatch: {
  receiving_doc_match_score?: number | string | null;
  receiving_doc_analysis?: unknown;
  receiving_doc_image_url?: string | null;
  receiving_doc_pdf_url?: string | null;
}): {
  has_receiving_upload: boolean;
  match_score: number | null;
  verification: ReceivingDocVerification | null;
  analysis: ReceivingDocAnalysisSnapshot | null;
} {
  const has_receiving_upload = Boolean(
    dispatch.receiving_doc_image_url || dispatch.receiving_doc_pdf_url
  );
  const analysis = parseReceivingDocAnalysis(dispatch.receiving_doc_analysis);
  const match_score =
    dispatch.receiving_doc_match_score != null
      ? Number(dispatch.receiving_doc_match_score)
      : analysis?.verification.match_score ?? null;

  return {
    has_receiving_upload,
    match_score,
    verification: analysis?.verification ?? null,
    analysis,
  };
}