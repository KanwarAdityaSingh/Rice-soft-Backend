import {
  InwardSlipLot,
  InwardSlipLotEnriched,
  InwardSlipLotResponse,
  LotInwardSlipPassSummary,
} from '../models/inward-slip-lot.model';

function formatIspDate(value: Date | string): string {
  if (typeof value === 'string') {
    return value.slice(0, 10);
  }
  return value.toISOString().slice(0, 10);
}

export function toInwardSlipLotResponse(lot: InwardSlipLotEnriched): InwardSlipLotResponse {
  const passDateFromJoin =
    lot.inward_slip_pass_isp_date != null ? formatIspDate(lot.inward_slip_pass_isp_date) : null;
  const passDateFromStored =
    lot.inward_slip_pass_created_at != null
      ? lot.inward_slip_pass_created_at.toISOString().slice(0, 10)
      : null;
  const inward_slip_pass_date = passDateFromJoin ?? passDateFromStored;

  let inward_slip_pass: LotInwardSlipPassSummary | null = null;
  const party_name = lot.inward_slip_pass_party_name ?? null;

  if (lot.inward_slip_pass_id && lot.inward_slip_pass_slip_number && inward_slip_pass_date) {
    inward_slip_pass = {
      id: lot.inward_slip_pass_id,
      slip_number: lot.inward_slip_pass_slip_number,
      date: inward_slip_pass_date,
      party_name: party_name ?? '',
    };
  }

  return {
    id: lot.id,
    sauda_id: lot.sauda_id,
    godown_id: lot.godown_id,
    serial_number: Number(lot.serial_number),
    lot_number: lot.lot_number,
    rice_category: lot.rice_category,
    rice_code_id: lot.rice_code_id,
    rice_type: lot.rice_type,
    rice_length_id: lot.rice_length_id,
    no_of_bags: lot.no_of_bags,
    bag_weight: lot.bag_weight ? parseFloat(lot.bag_weight.toString()) : null,
    total_weight: lot.total_weight ? parseFloat(lot.total_weight.toString()) : null,
    bill_weight: parseFloat(lot.bill_weight.toString()),
    received_weight: parseFloat(lot.received_weight.toString()),
    rate: parseFloat(lot.rate.toString()),
    amount: lot.amount ? parseFloat(lot.amount.toString()) : null,
    inward_slip_pass_created_at: lot.inward_slip_pass_created_at
      ? lot.inward_slip_pass_created_at.toISOString()
      : null,
    inward_slip_pass_date,
    inward_slip_pass_id: lot.inward_slip_pass_id ?? null,
    inward_slip_pass_slip_number: lot.inward_slip_pass_slip_number ?? null,
    party_name,
    kaanta_id: lot.kaanta_id ?? null,
    inward_slip_pass,
    created_at: lot.created_at.toISOString(),
    updated_at: lot.updated_at.toISOString(),
  };
}

/** Map plain lot rows (no ISP join) for create/update paths. */
export function toInwardSlipLotResponsePlain(lot: InwardSlipLot): InwardSlipLotResponse {
  return toInwardSlipLotResponse({
    ...lot,
    inward_slip_pass_id: null,
    inward_slip_pass_slip_number: null,
    inward_slip_pass_isp_date: null,
    inward_slip_pass_party_name: null,
    kaanta_id: null,
  });
}
