/** Stored on invoice_dispatches.other_transport_charges (JSONB). */
export interface OtherTransportCharge {
  name: string;
  amount: number;
}

export interface DispatchHandlingChargeInput {
  transportation_cost?: number | null;
  loading_charge?: number | null;
  unloading_charge?: number | null;
  bilty_charge?: number | null;
  other_transport_charges?: OtherTransportChargeInput[];
}

export interface OtherTransportChargeInput {
  name: string;
  amount: number;
}

/** API breakdown row (from header columns). All amounts are lumpsum. */
export interface InvoiceDispatchTransportChargeResponse {
  charge_kind: 'transportation' | 'loading' | 'unloading' | 'bilty' | 'other';
  label: string;
  custom_name: string | null;
  amount: number;
}
