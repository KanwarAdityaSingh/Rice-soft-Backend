import { RiceType } from './lead.model';
import type { RiceCategory } from '../constants/rice-categories';

export interface InwardSlipLot {
  id: string;
  sauda_id: string;
  godown_id: string;
  /** Global ascending serial; auto-assigned; only tip may be deleted */
  serial_number: number;
  lot_number: string;
  rice_category: RiceCategory;
  rice_code_id: string | null;
  rice_type: RiceType;
  rice_length_id: string | null;
  no_of_bags: number;
  bag_weight: number | null;
  total_weight: number | null;
  bill_weight: number;
  received_weight: number;
  rate: number;
  amount: number | null;
  /** UTC midnight for inward_slip_passes.date (slip business date, not pass created_at). */
  inward_slip_pass_created_at: Date | null;
  created_at: Date;
  updated_at: Date;
  created_by: string | null;
  updated_by: string | null;
}

export interface CreateInwardSlipLotDTO {
  sauda_id: string;
  godown_id: string;
  lot_number: string;
  rice_category: RiceCategory;
  rice_code_id: string | null;
  rice_type: RiceType;
  rice_length_id: string | null;
  no_of_bags: number;
  bag_weight?: number;
  bill_weight: number;
  received_weight: number;
  rate: number;
  inward_slip_pass_created_at?: Date | null;
  created_by?: string;
}

export interface UpdateInwardSlipLotDTO {
  godown_id?: string;
  lot_number?: string;
  no_of_bags?: number;
  bag_weight?: number;
  bill_weight?: number;
  received_weight?: number;
  rate?: number;
  updated_by?: string;
}

/** Linked inward slip pass (via kaanta for LOT-{kaanta_id} lots). */
export interface LotInwardSlipPassSummary {
  id: string;
  slip_number: string;
  /** YYYY-MM-DD — same as inward_slip_passes.date */
  date: string;
  party_name: string;
}

/** Lot row plus optional join fields from kaantas → inward_slip_passes. */
export interface InwardSlipLotEnriched extends InwardSlipLot {
  inward_slip_pass_id: string | null;
  inward_slip_pass_slip_number: string | null;
  /** Raw ISP date from join (authoritative when present). */
  inward_slip_pass_isp_date: Date | string | null;
  inward_slip_pass_party_name: string | null;
  kaanta_id: string | null;
}

export interface InwardSlipLotResponse {
  id: string;
  sauda_id: string;
  godown_id: string;
  serial_number: number;
  lot_number: string;
  rice_category: RiceCategory;
  rice_code_id: string | null;
  rice_type: RiceType;
  rice_length_id: string | null;
  no_of_bags: number;
  bag_weight: number | null;
  total_weight: number | null;
  bill_weight: number;
  received_weight: number;
  rate: number;
  amount: number | null;
  inward_slip_pass_created_at: string | null;
  /** YYYY-MM-DD — inward slip pass business date (preferred for UI). */
  inward_slip_pass_date: string | null;
  inward_slip_pass_id: string | null;
  inward_slip_pass_slip_number: string | null;
  /** From linked inward slip pass (null when lot has no ISP join). */
  party_name: string | null;
  kaanta_id: string | null;
  inward_slip_pass: LotInwardSlipPassSummary | null;
  created_at: string;
  updated_at: string;
}
