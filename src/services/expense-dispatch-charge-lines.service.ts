import { invoiceDispatchDAO } from '../dao/invoice-dispatch.dao';
import { vehicleDAO } from '../dao/vehicle.dao';
import type {
  CreateExpenseEntityLinkDTO,
  CreateExpenseLineDTO,
  ExpenseLineTransportBreakdownItem,
  SuggestedExpenseLineFromEntity,
} from '../models/expense.model';
import type { InvoiceDispatch } from '../models/invoice-dispatch.model';
import {
  buildTransportChargeBreakdown,
  parseOtherTransportCharges,
  sumTransportChargeBreakdown,
} from '../utils/invoice-dispatch-handling-charges';
import { NotFoundError, ValidationError } from '../utils/errors';

export type EntityTransportChargePreview = {
  entity_type: 'invoice_dispatch';
  entity_id: string;
  invoice_number: string;
  party_name: string;
  lr_number: string | null;
  vehicle_number: string | null;
  transport_charge_total: number;
  transport_charges: ExpenseLineTransportBreakdownItem[];
  /** One expense line for this dispatch — breakdown is nested inside. */
  suggested_expense_line: SuggestedExpenseLineFromEntity;
};

export class ExpenseDispatchChargeLinesService {
  async buildInvoiceDispatchPreview(invoiceDispatchId: string): Promise<EntityTransportChargePreview> {
    const dispatch = await invoiceDispatchDAO.findById(invoiceDispatchId);
    if (!dispatch) throw new NotFoundError('Invoice dispatch not found');
    return this.previewFromDispatch(dispatch);
  }

  async previewFromDispatch(dispatch: InvoiceDispatch): Promise<EntityTransportChargePreview> {
    const other_transport_charges = parseOtherTransportCharges(dispatch.other_transport_charges);
    const breakdownRows = buildTransportChargeBreakdown({
      ...dispatch,
      other_transport_charges,
    });
    const transport_charge_total = sumTransportChargeBreakdown(breakdownRows);

    if (transport_charge_total <= 0) {
      throw new ValidationError('This dispatch has no transport charges to expense');
    }

    const transport_charges = breakdownRows.map((c) => ({
      charge_kind: c.charge_kind,
      label: c.label,
      amount: c.amount,
    }));

    const vehicle_number = await this.resolveVehicleNumber(dispatch.vehicle_id);
    const suggested_expense_line = this.buildLineForDispatch(
      dispatch,
      transport_charges,
      vehicle_number,
      1
    );

    return {
      entity_type: 'invoice_dispatch',
      entity_id: dispatch.id,
      invoice_number: dispatch.internal_invoice_number,
      party_name: dispatch.party_name,
      lr_number: dispatch.lr_number,
      vehicle_number,
      transport_charge_total,
      transport_charges,
      suggested_expense_line,
    };
  }

  /** One expense line per linked invoice dispatch (amount = total; charges nested). */
  buildLineForDispatch(
    dispatch: Pick<
      InvoiceDispatch,
      'id' | 'internal_invoice_number' | 'party_name' | 'lr_number' | 'route_description'
    >,
    transport_charges: ExpenseLineTransportBreakdownItem[],
    vehicleNumber: string | null | undefined,
    lineNumber: number
  ): SuggestedExpenseLineFromEntity {
    const total = transport_charges.reduce((sum, c) => sum + c.amount, 0);
    const particularRef = `${dispatch.internal_invoice_number} - ${dispatch.party_name}`.trim();
    const route = this.parseRoute(dispatch.route_description);

    return {
      line_number: lineNumber,
      linked_entity_type: 'invoice_dispatch',
      linked_entity_id: dispatch.id,
      reference_number: particularRef,
      description: `Freight - ${dispatch.internal_invoice_number} - ${dispatch.party_name}`,
      quantity: 1,
      unit: 'trip',
      rate: total,
      amount: total,
      vehicle_number: vehicleNumber ?? undefined,
      from_location: route.from,
      to_location: route.to,
      transport_charge_breakdown: transport_charges,
    };
  }

  async buildLinesFromEntityLinks(
    links: CreateExpenseEntityLinkDTO[]
  ): Promise<CreateExpenseLineDTO[]> {
    const lines: CreateExpenseLineDTO[] = [];
    let lineNo = 1;

    for (const link of links) {
      if (link.entity_type !== 'invoice_dispatch') continue;
      const dispatch = await invoiceDispatchDAO.findById(link.entity_id);
      if (!dispatch) continue;

      const other = parseOtherTransportCharges(dispatch.other_transport_charges);
      const breakdownRows = buildTransportChargeBreakdown({
        ...dispatch,
        other_transport_charges: other,
      });
      if (breakdownRows.length === 0) continue;

      const transport_charges = breakdownRows.map((c) => ({
        charge_kind: c.charge_kind,
        label: c.label,
        amount: c.amount,
      }));

      const vehicle_number = await this.resolveVehicleNumber(dispatch.vehicle_id);
      lines.push(
        this.buildLineForDispatch(dispatch, transport_charges, vehicle_number, lineNo++)
      );
    }

    return lines;
  }

  private parseRoute(routeDescription: string | null | undefined): {
    from?: string;
    to?: string;
  } {
    if (!routeDescription?.trim()) return {};
    const parts = routeDescription.split(/\s*[-–→>]\s*/).map((p) => p.trim()).filter(Boolean);
    if (parts.length >= 2) {
      return { from: parts[0], to: parts[parts.length - 1] };
    }
    return {};
  }

  private async resolveVehicleNumber(vehicleId: string | null | undefined): Promise<string | null> {
    if (!vehicleId) return null;
    try {
      const vehicle = await vehicleDAO.findById(vehicleId);
      return vehicle?.vehicle_number ?? null;
    } catch {
      return null;
    }
  }
}

export const expenseDispatchChargeLinesService = new ExpenseDispatchChargeLinesService();
