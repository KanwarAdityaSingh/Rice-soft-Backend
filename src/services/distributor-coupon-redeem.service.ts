import { db } from '../database/connection';
import { invoiceDispatchDAO } from '../dao/invoice-dispatch.dao';
import { RedemptionDAO } from '../dao/redemption.dao';
import { couponDistributorRedeemDAO } from '../dao/coupon-distributor-redeem.dao';
import { CouponBatchDAO } from '../dao/coupon-batch.dao';
import { Coupon } from '../models/coupon.model';
import { CouponStateMachine } from './coupon-state.machine';
import {
  distributorRedemptionIdempotencyKey,
  generatePublicRef,
  parseCouponSerialSequence,
} from '../utils/coupon.helpers';
import { BadRequestError, NotFoundError, ValidationError } from '../utils/errors';
import { MAX_DISTRIBUTOR_REDEEM_COUPONS } from '../constants/coupon-status';

export type DistributorRedeemSerialRange = { from_serial: string; to_serial: string };

export type DistributorRedeemSelection =
  | { mode: 'next_available'; count: number }
  | { mode: 'serial_range'; from_serial: string; to_serial: string }
  | { mode: 'serial_ranges'; ranges: DistributorRedeemSerialRange[] };

export type DistributorRedeemConfirmRequest = {
  invoice_dispatch_id: string;
  selection: DistributorRedeemSelection;
  idempotency_key: string;
};

export type DistributorRedeemPreviewResult = {
  invoice_dispatch_id: string;
  internal_invoice_number: string;
  dispatch_date: string | null;
  party_name: string;
  coupon_count: number;
  base_total_paise: number;
  bonus_total_paise: number;
  total_paise: number;
  from_serial: string | null;
  to_serial: string | null;
  coupons: Array<{
    code: string;
    serial_number: string;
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
    code: string;
    serial_number: string;
    totalAmountPaise: number;
  }>;
};

export class DistributorCouponRedeemService {
  constructor(
    private distributorDAO = couponDistributorRedeemDAO,
    private redemptionDAO = new RedemptionDAO(),
    private batchDAO = new CouponBatchDAO(),
    private stateMachine = new CouponStateMachine()
  ) {}

  listInvoices(filters: { search?: string; page?: number; limit?: number }) {
    return this.distributorDAO.listInvoicesWithRedeemableCoupons(filters);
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

  async preview(
    invoiceDispatchId: string,
    selection: DistributorRedeemSelection
  ): Promise<DistributorRedeemPreviewResult> {
    const dispatch = await this.assertInvoiceExists(invoiceDispatchId);
    const pool = await this.distributorDAO.listRedeemableCouponsForInvoice(invoiceDispatchId);
    const selected = await this.applySelection(pool, selection);
    this.assertValidSelection(selected, selection);
    return this.buildPreview(dispatch, selected);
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

      const dispatch = await this.assertInvoiceExists(request.invoice_dispatch_id);
      const pool = await this.distributorDAO.listRedeemableCouponsForInvoice(
        request.invoice_dispatch_id,
        client,
        true
      );
      const selected = await this.applySelection(pool, request.selection);
      this.assertValidSelection(selected, request.selection);

      const bulkRef = await this.distributorDAO.allocateBulkPaymentReference(client);
      const partyName = (dispatch.party_name || '').trim();
      const redeemedAt = new Date();
      const redemptions: DistributorRedeemConfirmResult['redemptions'] = [];

      for (const coupon of selected) {
        const base = coupon.face_value_paise;
        const redemption = await this.redemptionDAO.createDistributorPaid(
          {
            public_ref: generatePublicRef(),
            coupon_id: coupon.coupon_id,
            coupon_batch_id: coupon.coupon_batch_id,
            code: coupon.code,
            base_amount_paise: base,
            total_amount_paise: base,
            invoice_dispatch_id: request.invoice_dispatch_id,
            party_name_snapshot: partyName,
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
            reason: 'distributor invoice redeem',
            metadata: {
              bulk_payment_reference: bulkRef,
              invoice_dispatch_id: request.invoice_dispatch_id,
              redemption_id: redemption.redemption_id,
            },
            redeemedAt,
          },
          client
        );

        redemptions.push({
          redemptionId: redemption.redemption_id,
          publicRef: redemption.public_ref,
          code: coupon.code,
          serial_number: coupon.serial_number,
          totalAmountPaise: base,
        });
      }

      const preview = this.buildPreview(dispatch, selected);
      const response: DistributorRedeemConfirmResult = {
        ...preview,
        bulk_payment_reference: bulkRef,
        payout_status: 'paid',
        redemptions,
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
    const { settlement, lines } =
      await this.distributorDAO.findSettlementsByBulkReference(bulkPaymentReference);
    if (!settlement) throw new NotFoundError('Settlement not found');
    return { settlement, lines };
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
    selection: DistributorRedeemSelection
  ): Promise<Coupon[]> {
    if (selection.mode === 'next_available') {
      return pool.slice(0, selection.count);
    }

    if (selection.mode === 'serial_range') {
      const picked = await this.resolveSerialRangeOnPool(pool, selection);
      return this.sortCouponsForDisplay(picked);
    }

    const merged = new Map<string, Coupon>();
    for (const range of selection.ranges) {
      const picked = await this.resolveSerialRangeOnPool(pool, range);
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
   * One inclusive serial range within a single coupon batch.
   * Endpoints must exist on the invoice redeemable pool.
   */
  private async resolveSerialRangeOnPool(
    pool: Coupon[],
    range: DistributorRedeemSerialRange
  ): Promise<Coupon[]> {
    const fromNorm = range.from_serial.trim().toUpperCase();
    const toNorm = range.to_serial.trim().toUpperCase();
    const fromCoupon = pool.find((c) => c.serial_number.trim().toUpperCase() === fromNorm);
    const toCoupon = pool.find((c) => c.serial_number.trim().toUpperCase() === toNorm);

    if (!fromCoupon || !toCoupon) {
      throw new BadRequestError(
        'Serial range endpoints must match redeemable coupons on this invoice'
      );
    }
    if (fromCoupon.coupon_batch_id !== toCoupon.coupon_batch_id) {
      throw new BadRequestError(
        'from_serial and to_serial must be from the same coupon batch; use mode serial_ranges for multiple batches'
      );
    }

    const batch = await this.batchDAO.findById(fromCoupon.coupon_batch_id);
    if (!batch) throw new NotFoundError('Coupon batch not found');

    const fromSeq = parseCouponSerialSequence(range.from_serial, batch.batch_code);
    const toSeq = parseCouponSerialSequence(range.to_serial, batch.batch_code);
    if (fromSeq == null || toSeq == null) {
      throw new ValidationError(`Serial numbers must belong to batch ${batch.batch_code}-NNNNNN`);
    }
    if (fromSeq > toSeq) {
      throw new ValidationError('from_serial must be less than or equal to to_serial');
    }

    return pool.filter(
      (c) =>
        c.coupon_batch_id === fromCoupon.coupon_batch_id &&
        c.batch_sequence >= fromSeq &&
        c.batch_sequence <= toSeq
    );
  }

  private assertValidSelection(
    selected: Coupon[],
    selection: DistributorRedeemSelection
  ): void {
    if (selected.length === 0) {
      throw new BadRequestError('No redeemable coupons matched the selection on this invoice');
    }
    if (selected.length > MAX_DISTRIBUTOR_REDEEM_COUPONS) {
      throw new BadRequestError(
        `Distributor redeem supports at most ${MAX_DISTRIBUTOR_REDEEM_COUPONS} coupons per request`
      );
    }
    if (selection.mode === 'next_available' && selected.length < selection.count) {
      throw new BadRequestError(
        `Only ${selected.length} redeemable coupon(s) on this invoice; requested ${selection.count}`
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
    dispatch: { id: string; internal_invoice_number: string; dispatch_date: Date | string | null; party_name: string },
    selected: Coupon[]
  ): DistributorRedeemPreviewResult {
    const baseTotal = selected.reduce((s, c) => s + c.face_value_paise, 0);
    const first = selected[0];
    const last = selected[selected.length - 1];
    return {
      invoice_dispatch_id: dispatch.id,
      internal_invoice_number: dispatch.internal_invoice_number,
      dispatch_date: dispatch.dispatch_date
        ? new Date(dispatch.dispatch_date).toISOString().slice(0, 10)
        : null,
      party_name: dispatch.party_name,
      coupon_count: selected.length,
      base_total_paise: baseTotal,
      bonus_total_paise: 0,
      total_paise: baseTotal,
      from_serial: first?.serial_number ?? null,
      to_serial: last?.serial_number ?? null,
      coupons: selected.map((c) => ({
        code: c.code,
        serial_number: c.serial_number,
        face_value_paise: c.face_value_paise,
        expires_at: c.expires_at ? new Date(c.expires_at).toISOString() : null,
      })),
    };
  }
}

export const distributorCouponRedeemService = new DistributorCouponRedeemService();