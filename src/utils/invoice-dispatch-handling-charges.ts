import type { InvoiceDispatch } from '../models/invoice-dispatch.model';
import type {
  InvoiceDispatchTransportChargeResponse,
  OtherTransportCharge,
  OtherTransportChargeInput,
} from '../models/invoice-dispatch-handling-charge.model';
import { HANDLING_CHARGE_LABELS } from '../constants/invoice-dispatch-handling-charge';
import { ValidationError } from './errors';

export function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Parses a money amount; null when absent/invalid. Zero is allowed. */
function parseNonNegativeAmount(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = parseFloat(String(value));
  if (!Number.isFinite(n) || n < 0) return null;
  return roundMoney(n);
}

export function parseOtherTransportCharges(raw: unknown): OtherTransportCharge[] {
  if (!raw || !Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      if (!item || typeof item !== 'object') return null;
      const o = item as Record<string, unknown>;
      const name = String(o.name ?? '').trim();
      const amount =
        parseNonNegativeAmount(o.amount) ?? parseNonNegativeAmount(o.rate); // legacy rows
      if (!name || amount == null) return null;
      return { name, amount } satisfies OtherTransportCharge;
    })
    .filter(Boolean) as OtherTransportCharge[];
}

export function normalizeOtherInputs(
  inputs: OtherTransportChargeInput[] | undefined
): OtherTransportCharge[] {
  if (!inputs?.length) return [];
  return inputs.map((input) => {
    const name = String(input.name ?? '').trim();
    if (!name) throw new ValidationError('Other transport charge name is required');
    const amount = parseNonNegativeAmount(input.amount);
    if (amount == null) {
      throw new ValidationError('Other transport charge amount must be a non-negative number');
    }
    return { name, amount };
  });
}

function pushLumpsumRow(
  rows: InvoiceDispatchTransportChargeResponse[],
  charge_kind: InvoiceDispatchTransportChargeResponse['charge_kind'],
  label: string,
  amountRaw: unknown
): void {
  const amount = parseNonNegativeAmount(amountRaw);
  if (amount == null) return;
  rows.push({
    charge_kind,
    label,
    custom_name: charge_kind === 'other' ? label : null,
    amount,
  });
}

export function buildTransportChargeBreakdown(
  dispatch: Pick<
    InvoiceDispatch,
    | 'transportation_cost'
    | 'loading_charge'
    | 'unloading_charge'
    | 'bilty_charge'
    | 'other_transport_charges'
  >
): InvoiceDispatchTransportChargeResponse[] {
  const rows: InvoiceDispatchTransportChargeResponse[] = [];

  pushLumpsumRow(
    rows,
    'transportation',
    HANDLING_CHARGE_LABELS.transportation,
    dispatch.transportation_cost
  );
  pushLumpsumRow(rows, 'loading', HANDLING_CHARGE_LABELS.loading, dispatch.loading_charge);
  pushLumpsumRow(rows, 'unloading', HANDLING_CHARGE_LABELS.unloading, dispatch.unloading_charge);
  pushLumpsumRow(rows, 'bilty', HANDLING_CHARGE_LABELS.bilty, dispatch.bilty_charge);

  for (const other of parseOtherTransportCharges(dispatch.other_transport_charges)) {
    pushLumpsumRow(rows, 'other', other.name, other.amount);
  }

  return rows;
}

export function sumTransportChargeBreakdown(
  rows: InvoiceDispatchTransportChargeResponse[]
): number {
  return roundMoney(rows.reduce((sum, r) => sum + r.amount, 0));
}

export function totalTransportCostFromDispatch(
  dispatch: Pick<
    InvoiceDispatch,
    | 'transportation_cost'
    | 'loading_charge'
    | 'unloading_charge'
    | 'bilty_charge'
    | 'other_transport_charges'
  >
): number {
  return sumTransportChargeBreakdown(buildTransportChargeBreakdown(dispatch));
}
