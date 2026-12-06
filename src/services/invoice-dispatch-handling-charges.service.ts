import { PoolClient } from 'pg';
import { invoiceDispatchDAO } from '../dao/invoice-dispatch.dao';
import type { DispatchHandlingChargeInput } from '../models/invoice-dispatch-handling-charge.model';
import { normalizeOtherInputs } from '../utils/invoice-dispatch-handling-charges';

export class InvoiceDispatchHandlingChargesService {
  hasHandlingInput(data: DispatchHandlingChargeInput): boolean {
    return (
      data.transportation_cost !== undefined ||
      data.loading_charge !== undefined ||
      data.unloading_charge !== undefined ||
      data.bilty_charge !== undefined ||
      data.other_transport_charges !== undefined
    );
  }

  async persist(
    dispatchId: string,
    data: DispatchHandlingChargeInput,
    client?: PoolClient
  ): Promise<void> {
    const otherNormalized =
      data.other_transport_charges !== undefined
        ? normalizeOtherInputs(data.other_transport_charges)
        : undefined;

    await invoiceDispatchDAO.update(
      dispatchId,
      {
        ...(data.transportation_cost !== undefined
          ? { transportation_cost: data.transportation_cost ?? null }
          : {}),
        ...(data.loading_charge !== undefined ? { loading_charge: data.loading_charge ?? null } : {}),
        ...(data.unloading_charge !== undefined
          ? { unloading_charge: data.unloading_charge ?? null }
          : {}),
        ...(data.bilty_charge !== undefined ? { bilty_charge: data.bilty_charge ?? null } : {}),
        ...(otherNormalized !== undefined
          ? { other_transport_charges: otherNormalized }
          : {}),
      },
      client
    );
  }
}

export const invoiceDispatchHandlingChargesService =
  new InvoiceDispatchHandlingChargesService();
