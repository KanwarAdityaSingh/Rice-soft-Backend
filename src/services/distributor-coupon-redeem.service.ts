import { db } from '../database/connection';
import { invoiceDispatchDAO } from '../dao/invoice-dispatch.dao';
import { RedemptionDAO } from '../dao/redemption.dao';
import {
  couponDistributorRedeemDAO,
  DistributorRedeemableCouponRow,
} from '../dao/coupon-distributor-redeem.dao';
import { Coupon } from '../models/coupon.model';
import { CouponStateMachine } from './coupon-state.machine';
import { salesPartyDAO } from '../dao/sales-party.dao';
import {
  distributorRedemptionIdempotencyKey,
  generatePublicRef,
} from '../utils/coupon.helpers';
import { BadRequestError, NotFoundError, ValidationError } from '../utils/errors';
import { MAX_DISTRIBUTOR_REDEEM_COUPONS } from '../constants/coupon-status';
import { toCalendarYmd } from '../constants/financial-year';
import { debitNoteService } from './debit-note.service';

export type DistributorRedeemSerialRange = { from_serial: string; to_serial: string };

export type DistributorRedeemSelection =
  | { mode: 'next_available'; count: number }
  | { mode: 'serial_range'; from_serial: string; to_serial: string }
  | { mode: 'serial_ranges'; ranges: DistributorRedeemSerialRange[] };

export type DistributorRedeemConfirmRequest = {
  invoice_dispatch_id?: string;
  sales_party_id?: string;
  selection: DistributorRedeemSelection;
  idempotency_key: string;
};

export type DistributorRedeemPreviewResult = {
  invoice_dispatch_id: string | null;
  sales_party_id: string | null;
  internal_invoice_number: string | null;
  dispatch_date: string | null;
  party_name: string;
  coupon_count: number;
  base_total_paise: number;
  bonus_total_paise: number;
  total_paise: number;
  from_serial: string | null;
  to_serial: string | null;
  by_batch: Array<{
    coupon_batch_id: string;
    batch_code: string | null;
    batch_name: string | null;
    coupon_count: number;
    total_paise: number;
  }>;
  by_invoice: Array<{
    invoice_dispatch_id: string;
    internal_invoice_number: string;
    coupon_count: number;
    total_paise: number;
  }>;
  coupons: Array<{
    code: string;
    serial_number: string;
    coupon_batch_id: string;
    invoice_dispatch_id: string;
    internal_invoice_number: string;
    face_value_paise: number;
    expires_at: string | null;
  }>;
};

export type DistributorRedeemConfirmResult = DistributorRedeemPreviewResult & {
  bulk_payment_reference: string;
  payout_status: 'paid';
  redemptions: Array<{
    redemptionId: string;
    publicRef: string;
    coupon_id: string;
    code: string;
    serial_number: string;
    invoice_dispatch_id: string;
    totalAmountPaise: number;
  }>;
  debit_notes: Array<{
    debit_note_id: string;
    debit_note_number: string;
    invoice_dispatch_id: string;
    total_debit_amount: number;
  }>;
};

type PoolContext = { kind: 'invoice'; label: string } | { kind: 'party'; salesPartyId: string };

export class DistributorCouponRedeemService {
  constructor(
    private distributorDAO = couponDistributorRedeemDAO,
    private redemptionDAO = new RedemptionDAO(),
    private stateMachine = new CouponStateMachine()
  ) {}

  listInvoices(filters: { search?: string; page?: number; limit?: number }) {
    return this.distributorDAO.listInvoicesWithRedeemableCoupons(filters);
  }

  listParties(filters: { search?: string; page?: number; limit?: number }) {
    return this.distributorDAO.listPartiesWithRedeemableCoupons(filters);
  }

  async listPartySerialBounds(salesPartyId: string) {
    await this.assertSalesPartyExists(salesPartyId);
    const batches = await this.distributorDAO.listPartySerialBounds(salesPartyId);
    return { sales_party_id: salesPartyId, batches };
  }

  async listCandidates(invoiceDispatchId: string) {
    await this.assertInvoiceExists(invoiceDispatchId);
    const coupons = await this.distributorDAO.listRedeemableCouponsForInvoice(invoiceDispatchId);
    return {
      invoice_dispatch_id: invoiceDispatchId,
      coupon_count: coupons.length,
      coupons: coupons.map((c) => ({
        code: c.code,
        serial_number: c.serial_number,
        coupon_batch_id: c.coupon_batch_id,
        face_value_paise: c.face_value_paise,
        expires_at: c.expires_at ? new Date(c.expires_at).toISOString() : null,
      })),
    };
  }

  async listPartyCandidates(salesPartyId: string) {
    await this.assertSalesPartyExists(salesPartyId);
    const coupons = await this.distributorDAO.listRedeemableCouponsForParty(salesPartyId);
    const party = await salesPartyDAO.findById(salesPartyId);
    const batchMap = new Map<
      string,
      {
        coupon_batch_id: string;
        batch_code: string;
        batch_name: string | null;
        redeemable_count: number;
      }
    >();
    for (const c of coupons) {
      const b =
        batchMap.get(c.coupon_batch_id) ?? {
          coupon_batch_id: c.coupon_batch_id,
          batch_code: c.batch_code,
          batch_name: c.batch_name,
          redeemable_count: 0,
        };
      b.redeemable_count += 1;
      batchMap.set(c.coupon_batch_id, b);
    }
    return {
      sales_party_id: salesPartyId,
      party_name: party?.business_name ?? '',
      coupon_count: coupons.length,
      batches: [...batchMap.values()].sort((a, b) => a.batch_code.localeCompare(b.batch_code)),
      coupons: coupons.map((c) => ({
        code: c.code,
        serial_number: c.serial_number,
        coupon_batch_id: c.coupon_batch_id,
        batch_code: c.batch_code,
        batch_name: c.batch_name,
        invoice_dispatch_id: c.invoice_dispatch_id,
        internal_invoice_number: c.internal_invoice_number,
        face_value_paise: c.face_value_paise,
        expires_at: c.expires_at ? new Date(c.expires_at).toISOString() : null,
      })),
    };
  }

  async preview(
    request: {
      invoice_dispatch_id?: string;
      sales_party_id?: string;
      selection: DistributorRedeemSelection;
    }
  ): Promise<DistributorRedeemPreviewResult> {
    if (request.sales_party_id) {
      return this.previewForParty(request.sales_party_id, request.selection);
    }
    if (!request.invoice_dispatch_id) {
      throw new ValidationError('invoice_dispatch_id or sales_party_id is required');
    }
    return this.previewForInvoice(request.invoice_dispatch_id, request.selection);
  }

  async confirm(
    request: DistributorRedeemConfirmRequest,
    adminUserId?: string,
    context?: { ip?: string; userAgent?: string }
  ): Promise<DistributorRedeemConfirmResult> {
    const cached = await this.distributorDAO.findIdempotencyResult(request.idempotency_key);
    if (cached) {
      return cached.result as DistributorRedeemConfirmResult;
    }

    return db.transaction(async (client) => {
      const dup = await this.distributorDAO.findIdempotencyResult(request.idempotency_key, client);
      if (dup) return dup.result as DistributorRedeemConfirmResult;

      let pool: Coupon[];
      let selected: Coupon[];
      let partyName: string;
      let partyPoolForPreview: DistributorRedeemableCouponRow[] | undefined;
      let previewMeta: {
        invoice_dispatch_id: string | null;
        sales_party_id: string | null;
        internal_invoice_number: string | null;
        dispatch_date: string | null;
        party_name: string;
      };
      let poolByCouponId: Map<string, DistributorRedeemableCouponRow> | null = null;

      if (request.sales_party_id) {
        const party = await this.assertSalesPartyExists(request.sales_party_id);
        const partyPool = await this.distributorDAO.listRedeemableCouponsForParty(
          request.sales_party_id,
          client,
          true
        );
        pool = partyPool;
        poolByCouponId = new Map(partyPool.map((r) => [r.coupon_id, r]));
        partyPoolForPreview = partyPool;
        selected = await this.applySelection(pool, request.selection, {
          kind: 'party',
          salesPartyId: request.sales_party_id,
        });
        this.assertValidSelection(selected, request.selection, {
          kind: 'party',
          salesPartyId: request.sales_party_id,
        });
        this.assertPartyPoolConsistency(partyPool, selected, request.sales_party_id);
        partyName = party.business_name;
        previewMeta = {
          invoice_dispatch_id: null,
          sales_party_id: request.sales_party_id,
          internal_invoice_number: null,
          dispatch_date: null,
          party_name: partyName,
        };
      } else if (request.invoice_dispatch_id) {
        const dispatch = await this.assertInvoiceExists(request.invoice_dispatch_id);
        pool = await this.distributorDAO.listRedeemableCouponsForInvoice(
          request.invoice_dispatch_id,
          client,
          true
        );
        selected = await this.applySelection(pool, request.selection, {
          kind: 'invoice',
          label: 'this invoice',
        });
        this.assertValidSelection(selected, request.selection, { kind: 'invoice', label: 'this invoice' });
        partyName = (dispatch.party_name || '').trim();
        previewMeta = {
          invoice_dispatch_id: dispatch.id,
          sales_party_id: null,
          internal_invoice_number: dispatch.internal_invoice_number,
          dispatch_date: dispatch.dispatch_date
            ? new Date(dispatch.dispatch_date).toISOString().slice(0, 10)
            : null,
          party_name: partyName,
        };
      } else {
        throw new ValidationError('invoice_dispatch_id or sales_party_id is required');
      }

      const bulkRef = await this.distributorDAO.allocateBulkPaymentReference(client);
      const redeemedAt = new Date();
      const redemptions: DistributorRedeemConfirmResult['redemptions'] = [];

      for (const coupon of selected) {
        const base = coupon.face_value_paise;
        const invoiceDispatchId =
          poolByCouponId?.get(coupon.coupon_id)?.invoice_dispatch_id ?? request.invoice_dispatch_id!;

        const dispatch = await invoiceDispatchDAO.findById(invoiceDispatchId);
        const partySnapshot =
          (dispatch?.party_name || '').trim() || partyName;

        const redemption = await this.redemptionDAO.createDistributorPaid(
          {
            public_ref: generatePublicRef(),
            coupon_id: coupon.coupon_id,
            coupon_batch_id: coupon.coupon_batch_id,
            code: coupon.code,
            base_amount_paise: base,
            total_amount_paise: base,
            invoice_dispatch_id: invoiceDispatchId,
            party_name_snapshot: partySnapshot,
            payment_reference: bulkRef,
            paid_by: adminUserId ?? null,
            idempotency_key: distributorRedemptionIdempotencyKey(
              request.idempotency_key,
              coupon.coupon_id
            ),
            redeemed_ip: context?.ip ?? null,
            redeemed_user_agent: context?.userAgent ?? null,
          },
          client
        );

        await this.stateMachine.transition(
          coupon,
          'redeemed',
          {
            changedBy: adminUserId ?? null,
            reason: request.sales_party_id
              ? 'distributor party redeem'
              : 'distributor invoice redeem',
            metadata: {
              bulk_payment_reference: bulkRef,
              invoice_dispatch_id: invoiceDispatchId,
              sales_party_id: request.sales_party_id ?? null,
              redemption_id: redemption.redemption_id,
            },
            redeemedAt,
          },
          client
        );

        redemptions.push({
          redemptionId: redemption.redemption_id,
          publicRef: redemption.public_ref,
          coupon_id: coupon.coupon_id,
          code: coupon.code,
          serial_number: coupon.serial_number,
          invoice_dispatch_id: invoiceDispatchId,
          totalAmountPaise: base,
        });
      }

      const debitNoteDate = toCalendarYmd(redeemedAt) ?? toCalendarYmd(new Date())!;
      const byInvoice = new Map<string, typeof redemptions>();
      for (const row of redemptions) {
        const bucket = byInvoice.get(row.invoice_dispatch_id) ?? [];
        bucket.push(row);
        byInvoice.set(row.invoice_dispatch_id, bucket);
      }

      const debit_notes: DistributorRedeemConfirmResult['debit_notes'] = [];
      for (const [invoiceDispatchId, items] of byInvoice) {
        const dn = await debitNoteService.createAndPostCouponRedemptionDebitNote(
          {
            invoice_dispatch_id: invoiceDispatchId,
            bulk_payment_reference: bulkRef,
            debit_note_date: debitNoteDate,
            lines: items.map((item) => ({
              coupon_id: item.coupon_id,
              redemption_id: item.redemptionId,
              serial_number: item.serial_number,
              code: item.code,
              taxable_amount: item.totalAmountPaise / 100,
            })),
          },
          adminUserId,
          client
        );
        debit_notes.push({
          debit_note_id: dn.id,
          debit_note_number: dn.debit_note_number,
          invoice_dispatch_id: invoiceDispatchId,
          total_debit_amount: dn.total_debit_amount,
        });
      }

      const preview = this.buildPreview(previewMeta, selected, partyPoolForPreview);
      const response: DistributorRedeemConfirmResult = {
        ...preview,
        bulk_payment_reference: bulkRef,
        payout_status: 'paid',
        redemptions,
        debit_notes,
      };

      await this.distributorDAO.insertIdempotency(
        {
          idempotency_key: request.idempotency_key,
          bulk_payment_reference: bulkRef,
          result: response as unknown as Record<string, unknown>,
          created_by: adminUserId ?? null,
        },
        client
      );

      return response;
    });
  }

  listSettlements(filters: {
    search?: string;
    fromDate?: string;
    toDate?: string;
    page?: number;
    limit?: number;
  }) {
    return this.distributorDAO.listSettlements(filters);
  }

  async getSettlement(bulkPaymentReference: string) {
    const { settlement, by_invoice, lines } =
      await this.distributorDAO.findSettlementsByBulkReference(bulkPaymentReference);
    if (!settlement) throw new NotFoundError('Settlement not found');
    return { settlement, by_invoice, lines };
  }

  private async previewForInvoice(
    invoiceDispatchId: string,
    selection: DistributorRedeemSelection
  ): Promise<DistributorRedeemPreviewResult> {
    const dispatch = await this.assertInvoiceExists(invoiceDispatchId);
    const pool = await this.distributorDAO.listRedeemableCouponsForInvoice(invoiceDispatchId);
    const selected = await this.applySelection(pool, selection, {
      kind: 'invoice',
      label: 'this invoice',
    });
    this.assertValidSelection(selected, selection, { kind: 'invoice', label: 'this invoice' });
    return this.buildPreview(
      {
        invoice_dispatch_id: dispatch.id,
        sales_party_id: null,
        internal_invoice_number: dispatch.internal_invoice_number,
        dispatch_date: dispatch.dispatch_date
          ? new Date(dispatch.dispatch_date).toISOString().slice(0, 10)
          : null,
        party_name: dispatch.party_name,
      },
      selected
    );
  }

  private async previewForParty(
    salesPartyId: string,
    selection: DistributorRedeemSelection
  ): Promise<DistributorRedeemPreviewResult> {
    const party = await this.assertSalesPartyExists(salesPartyId);
    const pool = await this.distributorDAO.listRedeemableCouponsForParty(salesPartyId);
    const selected = await this.applySelection(pool, selection, {
      kind: 'party',
      salesPartyId,
    });
    this.assertValidSelection(selected, selection, { kind: 'party', salesPartyId });
    this.assertPartyPoolConsistency(pool, selected, salesPartyId);
    return this.buildPreview(
      {
        invoice_dispatch_id: null,
        sales_party_id: salesPartyId,
        internal_invoice_number: null,
        dispatch_date: null,
        party_name: party.business_name,
      },
      selected,
      pool
    );
  }

  private async assertSalesPartyExists(salesPartyId: string) {
    const party = await salesPartyDAO.findById(salesPartyId);
    if (!party) throw new NotFoundError('Sales party not found');
    return party;
  }

  private assertPartyPoolConsistency(
    pool: DistributorRedeemableCouponRow[],
    selected: Coupon[],
    salesPartyId: string
  ): void {
    const poolById = new Map(pool.map((c) => [c.coupon_id, c]));
    for (const c of selected) {
      const row = poolById.get(c.coupon_id);
      if (!row) {
        throw new BadRequestError('Selection includes a coupon that is not redeemable for this party');
      }
      if (row.sales_party_id !== salesPartyId) {
        throw new BadRequestError('All selected coupons must belong to the chosen party');
      }
    }
  }

  private async assertInvoiceExists(invoiceDispatchId: string) {
    const dispatch = await invoiceDispatchDAO.findById(invoiceDispatchId);
    if (!dispatch) throw new NotFoundError('Invoice dispatch not found');
    if (dispatch.status !== 'confirmed') {
      throw new BadRequestError('Only confirmed invoices support distributor redeem');
    }
    if (dispatch.to_godown_id) {
      throw new BadRequestError('Godown transfer invoices are not eligible for distributor redeem');
    }
    return dispatch;
  }

  private async applySelection(
    pool: Coupon[],
    selection: DistributorRedeemSelection,
    ctx: PoolContext
  ): Promise<Coupon[]> {
    const scopeLabel = ctx.kind === 'party' ? 'this party' : ctx.label;

    if (selection.mode === 'next_available') {
      return pool.slice(0, selection.count);
    }

    if (selection.mode === 'serial_range') {
      const picked = this.resolveSerialRangeOnPool(pool, selection, scopeLabel);
      return this.sortCouponsForDisplay(picked);
    }

    const merged = new Map<string, Coupon>();
    for (const range of selection.ranges) {
      const picked = this.resolveSerialRangeOnPool(pool, range, scopeLabel);
      for (const c of picked) {
        merged.set(c.coupon_id, c);
      }
    }
    return this.sortCouponsForDisplay([...merged.values()]);
  }

  private sortCouponsForDisplay(coupons: Coupon[]): Coupon[] {
    return [...coupons].sort((a, b) => {
      if (a.coupon_batch_id !== b.coupon_batch_id) {
        return a.coupon_batch_id.localeCompare(b.coupon_batch_id);
      }
      return a.batch_sequence - b.batch_sequence;
    });
  }

  /**
   * Inclusive range between endpoints in redeem pool order (batch_id, then batch_sequence).
   * Not batch-scoped: from/to may be different batches if both lie in the pool.
   */
  private resolveSerialRangeOnPool(
    pool: Coupon[],
    range: DistributorRedeemSerialRange,
    scopeLabel: string
  ): Coupon[] {
    const fromNorm = range.from_serial.trim().toUpperCase();
    const toNorm = range.to_serial.trim().toUpperCase();
    const sorted = this.sortCouponsForDisplay(pool);

    const indexOfSerial = (norm: string): number =>
      sorted.findIndex((c) => c.serial_number.trim().toUpperCase() === norm);

    let fromIndex = indexOfSerial(fromNorm);
    let toIndex = indexOfSerial(toNorm);

    if (fromIndex < 0 || toIndex < 0) {
      throw new BadRequestError(
        `Serial range endpoints must match redeemable coupons for ${scopeLabel}`
      );
    }
    if (fromIndex > toIndex) {
      throw new ValidationError(
        'from_serial must not be after to_serial in redeem pool order (batch, then sequence); swap endpoints or use serial_ranges for disjoint spans'
      );
    }

    return sorted.slice(fromIndex, toIndex + 1);
  }

  private assertValidSelection(
    selected: Coupon[],
    selection: DistributorRedeemSelection,
    ctx: PoolContext
  ): void {
    const scopeLabel = ctx.kind === 'party' ? 'this party' : ctx.label;

    if (selected.length === 0) {
      throw new BadRequestError(`No redeemable coupons matched the selection for ${scopeLabel}`);
    }
    if (selected.length > MAX_DISTRIBUTOR_REDEEM_COUPONS) {
      throw new BadRequestError(
        `Distributor redeem supports at most ${MAX_DISTRIBUTOR_REDEEM_COUPONS} coupons per request`
      );
    }
    if (selection.mode === 'next_available' && selected.length < selection.count) {
      throw new BadRequestError(
        `Only ${selected.length} redeemable coupon(s) for ${scopeLabel}; requested ${selection.count}`
      );
    }

    const now = new Date();
    const expired = selected.filter((c) => c.expires_at && new Date(c.expires_at) < now);
    if (expired.length > 0) {
      throw new BadRequestError(
        `Selection includes expired coupons: ${expired.map((c) => c.code).join(', ')}`
      );
    }
  }

  private buildPreview(
    meta: {
      invoice_dispatch_id: string | null;
      sales_party_id: string | null;
      internal_invoice_number: string | null;
      dispatch_date: string | null;
      party_name: string;
    },
    selected: Coupon[],
    partyPool?: DistributorRedeemableCouponRow[]
  ): DistributorRedeemPreviewResult {
    const baseTotal = selected.reduce((s, c) => s + c.face_value_paise, 0);
    const first = selected[0];
    const last = selected[selected.length - 1];

    const metaByCouponId = new Map(
      (partyPool ?? []).map((r) => [r.coupon_id, r])
    );

    const byBatchMap = new Map<
      string,
      { coupon_batch_id: string; coupon_count: number; total_paise: number }
    >();
    const byInvoiceMap = new Map<
      string,
      { invoice_dispatch_id: string; internal_invoice_number: string; coupon_count: number; total_paise: number }
    >();

    for (const c of selected) {
      const batchKey = c.coupon_batch_id;
      const b = byBatchMap.get(batchKey) ?? {
        coupon_batch_id: batchKey,
        coupon_count: 0,
        total_paise: 0,
      };
      b.coupon_count += 1;
      b.total_paise += c.face_value_paise;
      byBatchMap.set(batchKey, b);

      const ext = metaByCouponId.get(c.coupon_id);
      const invId = ext?.invoice_dispatch_id ?? meta.invoice_dispatch_id;
      const invNum = ext?.internal_invoice_number ?? meta.internal_invoice_number ?? '';
      if (invId) {
        const inv = byInvoiceMap.get(invId) ?? {
          invoice_dispatch_id: invId,
          internal_invoice_number: invNum,
          coupon_count: 0,
          total_paise: 0,
        };
        inv.coupon_count += 1;
        inv.total_paise += c.face_value_paise;
        byInvoiceMap.set(invId, inv);
      }
    }

    return {
      invoice_dispatch_id: meta.invoice_dispatch_id,
      sales_party_id: meta.sales_party_id,
      internal_invoice_number: meta.internal_invoice_number,
      dispatch_date: meta.dispatch_date,
      party_name: meta.party_name,
      coupon_count: selected.length,
      base_total_paise: baseTotal,
      bonus_total_paise: 0,
      total_paise: baseTotal,
      from_serial: first?.serial_number ?? null,
      to_serial: last?.serial_number ?? null,
      by_batch: [...byBatchMap.values()].map((b) => {
        const sample = selected.find((c) => c.coupon_batch_id === b.coupon_batch_id);
        const ext = sample ? metaByCouponId.get(sample.coupon_id) : undefined;
        return {
          coupon_batch_id: b.coupon_batch_id,
          batch_code: ext?.batch_code ?? null,
          batch_name: ext?.batch_name ?? null,
          coupon_count: b.coupon_count,
          total_paise: b.total_paise,
        };
      }),
      by_invoice: [...byInvoiceMap.values()],
      coupons: selected.map((c) => {
        const ext = metaByCouponId.get(c.coupon_id);
        return {
          code: c.code,
          serial_number: c.serial_number,
          coupon_batch_id: c.coupon_batch_id,
          invoice_dispatch_id: ext?.invoice_dispatch_id ?? meta.invoice_dispatch_id ?? '',
          internal_invoice_number:
            ext?.internal_invoice_number ?? meta.internal_invoice_number ?? '',
          face_value_paise: c.face_value_paise,
          expires_at: c.expires_at ? new Date(c.expires_at).toISOString() : null,
        };
      }),
    };
  }
}

export const distributorCouponRedeemService = new DistributorCouponRedeemService();