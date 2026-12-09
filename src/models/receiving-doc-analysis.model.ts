import type { BillOfSupplyExtraction } from '../services/bill-of-supply-extraction.service';
import type {
  BillOfSupplyExpectedSnapshot,
  ReceivingDocVerification,
} from '../services/receiving-doc-verification.service';

export interface ReceivingDocAnalysisSnapshot {
  analyzed_at: string;
  extraction: BillOfSupplyExtraction;
  expected: BillOfSupplyExpectedSnapshot;
  verification: ReceivingDocVerification;
}