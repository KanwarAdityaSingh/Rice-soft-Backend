import { db } from '../database/connection';
import { 
  PurchaseSummary, 
  SaudaSummaryDetails,
  IspSummaryDetails,
  LotSummaryDetails,
  SaudaBreakdown,
  BrokerCommissionSummary,
  BrokerCommissionSummaryLine,
  BrokerCommissionParty,
  BrokerCommissionPaymentAdviceRow,
  KaantaPurchaseOverview,
  KaantaMetricSummary,
  KaantaIspOverviewRow,
  KaantaPurchaseIspDetail,
  KaantaIspDetailHeader,
  KaantaPurchaseKaantaRow,
  KaantaPurchaseLotRow,
} from '../models/purchase-summary.model';
import { logger } from '../utils/logger';
import { formatSaudaDisplayId } from '../utils/sauda-display';
import { computeKaantaPricingNetWeight, floorToMoneyStep } from '../utils/money';
import type { RiceType } from '../models/lead.model';
import { brokerCommissionEntryDAO } from './broker-commission-entry.dao';
import {
  DEFAULT_CALCULATION_POLICY_ID,
  getCalculationPolicy,
  type CalculationPolicyId,
} from '../constants/calculation-policies';
import { resolvePolicyFromDate } from '../constants/financial-year';
import {
  computePurchaseStepTotals,
  type LotRowForMetrics,
  type SaudaRowForMetrics,
} from '../services/payment-calculation.engine';

export type PurchaseSummaryQueryOptions = {
  calculationPolicyId?: CalculationPolicyId;
};

function resolveCalculationPolicyId(
  policyDate: Date | string | null | undefined,
  override?: CalculationPolicyId
): CalculationPolicyId {
  if (override) {
    return override;
  }
  if (policyDate) {
    return resolvePolicyFromDate(policyDate).policyId;
  }
  return DEFAULT_CALCULATION_POLICY_ID;
}

export class PurchaseSummaryDAO {
  /**
   * Step totals from sauda commercial rules + lot lines + transportation.
   * When dana applies: base = gross×rate, dana subtracted separately; CD % uses base_amount.
   */
  private computeStepTotalsFromSaudaAndLots(
    sauda: SaudaRowForMetrics,
    lots: LotRowForMetrics[],
    transportationCost: number,
    baseAmountOverride?: number,
    danaDeductionAmount = 0,
    policyId: CalculationPolicyId = DEFAULT_CALCULATION_POLICY_ID
  ) {
    return computePurchaseStepTotals({
      sauda,
      lots,
      transportationCost,
      baseAmountOverride,
      danaDeductionAmount,
      policyId,
    });
  }

  /**
   * Get purchase summary for a single sauda
   * Aggregates all lots and applies sauda-level discounts/commissions
   */
  async getSaudaSummary(
    saudaId: string,
    godownId?: string,
    options?: PurchaseSummaryQueryOptions
  ): Promise<PurchaseSummary> {
    // Get sauda details
    const saudaQuery = `
      SELECT s.id, s.sauda_type, s.rice_category, s.rice_type, s.rice_length_id, s.rice_code_id, s.rate, s.broker_id,
             s.broker_commission, s.broker_commission_type, s.cash_discount, s.cash_discount_type,
             s.quantity, s.received_until_now, s.completion_percentage, s.purchaser_id, s.status, s.is_dana_required,
             s.sauda_date,
             rl.name AS rice_length_name
      FROM saudas s
      LEFT JOIN rice_lengths rl ON rl.rice_length_id = s.rice_length_id
      WHERE s.id = $1
    `;
    const saudaResult = await db.query(saudaQuery, [saudaId]);
    
    if (saudaResult.rows.length === 0) {
      throw new Error('Sauda not found');
    }
    
    const sauda = saudaResult.rows[0];
    const calculationPolicyId = resolveCalculationPolicyId(sauda.sauda_date, options?.calculationPolicyId);
    const calculationPolicy = getCalculationPolicy(calculationPolicyId);
    const financialYear = sauda.sauda_date
      ? resolvePolicyFromDate(
          sauda.sauda_date instanceof Date
            ? sauda.sauda_date.toISOString().split('T')[0]
            : String(sauda.sauda_date).split('T')[0]
        ).financialYear
      : null;

    // Get lots for this sauda; optional godownId scopes to physical stock in that godown
    const lotsParams: unknown[] = [saudaId];
    let lotsQuery = `
      SELECT id, lot_number, sauda_id, rice_type, no_of_bags, bag_weight, total_weight,
             bill_weight, received_weight, rate, amount, inward_slip_pass_created_at
      FROM inward_slip_lots
      WHERE sauda_id = $1
    `;
    if (godownId) {
      lotsQuery += ` AND godown_id = $2`;
      lotsParams.push(godownId);
    }
    lotsQuery += ` ORDER BY lot_number`;
    const lotsResult = await db.query(lotsQuery, lotsParams);
    const lots = lotsResult.rows;

    // Get ISPs linked to this sauda (via kaantas); optional godown filter on ISP
    const ispParams: unknown[] = [saudaId];
    let ispQuery = `
      SELECT DISTINCT isp.id, isp.slip_number, isp.date, v.vehicle_number, 
             isp.party_name, isp.transporter_id, isp.transportation_cost
      FROM inward_slip_passes isp
      INNER JOIN kaantas k ON k.inward_slip_pass_id = isp.id
      LEFT JOIN vehicles v ON v.id = isp.vehicle_id
      WHERE k.sauda_id = $1
    `;
    if (godownId) {
      ispQuery += ` AND isp.godown_id = $2`;
      ispParams.push(godownId);
    }
    ispQuery += ` ORDER BY isp.date DESC`;
    const ispResult = await db.query(ispQuery, ispParams);
    const isps = ispResult.rows;

    const transportationCost = isps.reduce((sum, isp) => sum + parseFloat(isp.transportation_cost || '0'), 0);

    // Price calculation when kaanta exists: base = min(kaanta, billCap) × rate; dana = dana_kg × rate (separate step).
    // billCap = said_sent (invoice) when set, else sum of lot bill_weight (sauda quantity).
    const totalBillWeight = lots.reduce(
      (sum, lot) => sum + parseFloat(String(lot.bill_weight ?? '0')),
      0
    );

    const kaantaParams: unknown[] = [saudaId];
    let kaantaQuery = `
      SELECT kaanta_weight, said_sent_weight
      FROM kaantas
      WHERE sauda_id = $1
    `;
    if (godownId) {
      kaantaQuery += ` AND godown_id = $2`;
      kaantaParams.push(godownId);
    }
    const kaantaResult = await db.query<{ kaanta_weight: unknown; said_sent_weight: unknown }>(kaantaQuery, kaantaParams);
    const totalKaantaWeight = kaantaResult.rows.reduce((sum, row) => sum + parseFloat(String(row.kaanta_weight || '0')), 0);
    const totalSaidSentWeight = kaantaResult.rows.reduce((sum, row) => sum + parseFloat(String(row.said_sent_weight || '0')), 0);

    let baseAmountOverride: number | undefined;
    let danaDeductionKg = 0;
    let danaDeductionAmount = 0;
    if (totalKaantaWeight > 0) {
      const shouldApplyDana = sauda.is_dana_required ?? false;
      const pricing = computeKaantaPricingNetWeight({
        totalKaantaWeight,
        totalBillWeight,
        totalSaidSentWeight,
        isDanaRequired: shouldApplyDana,
        useBillWeightOnly: sauda.sauda_type === 'exgodown',
      });
      const saudaRate = parseFloat(String(sauda.rate || '0'));
      const kaantaMoney = calculationPolicy.buildKaantaMoneyInputs(pricing, saudaRate);
      baseAmountOverride = kaantaMoney.baseAmountOverride;
      danaDeductionKg = pricing.danaDeductionKg;
      danaDeductionAmount = kaantaMoney.danaDeductionAmount;
    }

    const step = this.computeStepTotalsFromSaudaAndLots(
      sauda,
      lots,
      transportationCost,
      baseAmountOverride,
      danaDeductionAmount,
      calculationPolicyId
    );
    const {
      totalLots,
      totalBags,
      totalWeight,
      baseAmount,
      amountAfterDana,
      cashDiscountAmount,
      amountAfterDiscount,
      brokerCommissionAmount,
      amountAfterCommission,
      amountAfterTransportation,
      igstAmount,
      igstPercentage,
      finalTotalAmount,
    } = step;

    const receivedUntilNow = parseFloat(sauda.received_until_now || '0');
    const weightDifference = Math.abs(totalWeight - receivedUntilNow);
    if (weightDifference > 0.01) {
      logger.warn('Weight mismatch detected', {
        saudaId,
        totalWeightFromLots: totalWeight,
        receivedUntilNow,
        difference: weightDifference
      });
    }
    const completionPercentage = sauda.completion_percentage ? parseFloat(sauda.completion_percentage) : null;

    // Format lot details
    const lotDetails: LotSummaryDetails[] = lots.map(lot => ({
      id: lot.id,
      lot_number: lot.lot_number,
      sauda_id: lot.sauda_id,
      sauda_display_id: formatSaudaDisplayId(lot.sauda_id as string),
      rice_type: lot.rice_type,
      no_of_bags: parseInt(lot.no_of_bags || '0', 10),
      bag_weight: lot.bag_weight ? parseFloat(lot.bag_weight) : null,
      total_weight: lot.total_weight ? parseFloat(lot.total_weight) : null,
      bill_weight: parseFloat(lot.bill_weight),
      received_weight: parseFloat(lot.received_weight),
      rate: parseFloat(lot.rate),
      amount: lot.amount ? parseFloat(lot.amount) : null,
      inward_slip_pass_created_at: lot.inward_slip_pass_created_at
        ? new Date(lot.inward_slip_pass_created_at as string | Date).toISOString()
        : null,
    }));

    // Format ISP details
    const ispDetails: IspSummaryDetails[] = isps.map(isp => ({
      id: isp.id,
      slip_number: isp.slip_number,
      date: isp.date.toISOString().split('T')[0],
      vehicle_number: isp.vehicle_number,
      party_name: isp.party_name,
      transporter_id: isp.transporter_id,
      transportation_cost: isp.transportation_cost ? parseFloat(isp.transportation_cost) : null,
    }));

    // Format sauda details
    const saudaDetails: SaudaSummaryDetails = {
      id: sauda.id,
      display_id: formatSaudaDisplayId(sauda.id as string),
      sauda_type: sauda.sauda_type,
      rice_category: sauda.rice_category,
      rice_type: sauda.rice_type,
      rice_length_id: sauda.rice_length_id ?? null,
      rice_length_name: sauda.rice_length_name ?? null,
      rice_code_id: sauda.rice_code_id,
      rate: parseFloat(sauda.rate),
      broker_id: sauda.broker_id,
      broker_commission: sauda.broker_commission ? parseFloat(sauda.broker_commission) : null,
      broker_commission_type: sauda.broker_commission_type,
      cash_discount: sauda.cash_discount ? parseFloat(sauda.cash_discount) : null,
      cash_discount_type: sauda.cash_discount_type,
      quantity: sauda.quantity ? parseFloat(sauda.quantity) : null,
      received_until_now: receivedUntilNow,
      completion_percentage: completionPercentage,
      purchaser_id: sauda.purchaser_id,
      status: sauda.status,
    };

    logger.info('Sauda summary calculated', { saudaId, finalTotalAmount });

    return {
      sauda_id: saudaId,
      sauda_display_id: formatSaudaDisplayId(saudaId),
      financial_year: financialYear,
      calculation_policy_id: calculationPolicyId,
      total_lots: totalLots,
      total_bags: totalBags,
      total_weight: totalWeight,
      base_amount: baseAmount,
      ...(danaDeductionKg > 0
        ? {
            dana_deduction_kg: danaDeductionKg,
            dana_deduction_amount: step.danaDeductionAmount,
            amount_after_dana: amountAfterDana,
          }
        : {}),
      cash_discount_amount: cashDiscountAmount,
      amount_after_discount: amountAfterDiscount,
      broker_commission_amount: brokerCommissionAmount,
      amount_after_commission: amountAfterCommission,
      transportation_cost: transportationCost,
      amount_after_transportation: amountAfterTransportation,
      igst_amount: igstAmount,
      igst_percentage: igstPercentage,
      final_total_amount: finalTotalAmount,
      net_payable: finalTotalAmount,
      sauda_details: saudaDetails,
      isp_details: ispDetails,
      lot_details: lotDetails,
    };
  }

  /**
   * Get purchase summary for an ISP (aggregates all saudas in that ISP)
   * Returns combined summary with per-sauda breakdown
   */
  async getIspSummary(
    ispId: string,
    godownId?: string,
    options?: PurchaseSummaryQueryOptions
  ): Promise<PurchaseSummary> {
    // IGST removed - always set to 0
    const igstPercentage = 0;

    // Get ISP details
    const ispQuery = `
      SELECT isp.id, isp.godown_id, isp.slip_number, isp.date, v.vehicle_number, isp.party_name, 
             isp.transporter_id, isp.transportation_cost
      FROM inward_slip_passes isp
      LEFT JOIN vehicles v ON v.id = isp.vehicle_id
      WHERE isp.id = $1
    `;
    const ispResult = await db.query(ispQuery, [ispId]);
    
    if (ispResult.rows.length === 0) {
      throw new Error('Inward slip pass not found');
    }
    
    const isp = ispResult.rows[0];
    if (godownId && isp.godown_id !== godownId) {
      throw new Error('Inward slip pass not found');
    }

    const ispPolicyId = resolveCalculationPolicyId(isp.date, options?.calculationPolicyId);
    const ispFinancialYear = resolvePolicyFromDate(isp.date).financialYear;
    const saudaSummaryOptions: PurchaseSummaryQueryOptions = {
      calculationPolicyId: ispPolicyId,
    };

    // Get all saudas linked to this ISP (via kaantas)
    const saudasQuery = `
      SELECT DISTINCT s.id
      FROM saudas s
      INNER JOIN kaantas k ON k.sauda_id = s.id
      WHERE k.inward_slip_pass_id = $1
    `;
    const saudasResult = await db.query(saudasQuery, [ispId]);
    const saudaIds = saudasResult.rows.map(row => row.id);

    if (saudaIds.length === 0) {
      throw new Error('No saudas found for this ISP');
    }

    // Get summary for each sauda
    const saudaBreakdowns: SaudaBreakdown[] = [];
    let totalLots = 0;
    let totalBags = 0;
    let totalWeight = 0;
    let totalBaseAmount = 0;
    let totalDanaDeductionKg = 0;
    let totalDanaDeductionAmount = 0;
    let totalAmountAfterDana = 0;
    let totalCashDiscountAmount = 0;
    let totalAmountAfterDiscount = 0;
    let totalBrokerCommissionAmount = 0;
    let totalAmountAfterCommission = 0;
    let totalTransportationCost = 0;
    let totalAmountAfterTransportation = 0;
    let totalIgstAmount = 0;
    let totalFinalAmount = 0;

    for (const saudaId of saudaIds) {
      const saudaSummary = await this.getSaudaSummary(saudaId, godownId, saudaSummaryOptions);
      
      const breakdown: SaudaBreakdown = {
        sauda_id: saudaId,
        sauda_display_id: formatSaudaDisplayId(saudaId),
        sauda_details: saudaSummary.sauda_details!,
        total_lots: saudaSummary.total_lots,
        total_bags: saudaSummary.total_bags,
        total_weight: saudaSummary.total_weight,
        base_amount: saudaSummary.base_amount,
        ...(saudaSummary.dana_deduction_kg != null && saudaSummary.dana_deduction_kg > 0
          ? {
              dana_deduction_kg: saudaSummary.dana_deduction_kg,
              dana_deduction_amount: saudaSummary.dana_deduction_amount,
              amount_after_dana: saudaSummary.amount_after_dana,
            }
          : {}),
        cash_discount_amount: saudaSummary.cash_discount_amount,
        amount_after_discount: saudaSummary.amount_after_discount,
        broker_commission_amount: saudaSummary.broker_commission_amount,
        amount_after_commission: saudaSummary.amount_after_commission,
        transportation_cost: saudaSummary.transportation_cost,
        amount_after_transportation: saudaSummary.amount_after_transportation,
        igst_amount: saudaSummary.igst_amount,
        final_total_amount: saudaSummary.final_total_amount,
        lot_details: saudaSummary.lot_details || [],
      };
      
      saudaBreakdowns.push(breakdown);
      
      // Aggregate totals (Number() avoids JS "0" + "1.00" style string concatenation)
      totalLots += Number(saudaSummary.total_lots);
      totalBags += Number(saudaSummary.total_bags);
      totalWeight += Number(saudaSummary.total_weight);
      totalBaseAmount += Number(saudaSummary.base_amount);
      totalDanaDeductionKg += Number(saudaSummary.dana_deduction_kg ?? 0);
      totalDanaDeductionAmount += Number(saudaSummary.dana_deduction_amount ?? 0);
      totalAmountAfterDana += Number(saudaSummary.amount_after_dana ?? saudaSummary.base_amount);
      totalCashDiscountAmount += Number(saudaSummary.cash_discount_amount);
      totalAmountAfterDiscount += Number(saudaSummary.amount_after_discount);
      totalBrokerCommissionAmount += Number(saudaSummary.broker_commission_amount);
      totalAmountAfterCommission += Number(saudaSummary.amount_after_commission);
      totalTransportationCost += Number(saudaSummary.transportation_cost);
      totalAmountAfterTransportation += Number(saudaSummary.amount_after_transportation);
      totalIgstAmount += Number(saudaSummary.igst_amount);
      totalFinalAmount += Number(saudaSummary.final_total_amount);
    }

    // Format ISP details
    const ispDetails: IspSummaryDetails = {
      id: isp.id,
      slip_number: isp.slip_number,
      date: isp.date.toISOString().split('T')[0],
      vehicle_number: isp.vehicle_number,
      party_name: isp.party_name,
      transporter_id: isp.transporter_id,
      transportation_cost: isp.transportation_cost ? parseFloat(isp.transportation_cost) : null,
    };

    logger.info('ISP summary calculated', { ispId, totalFinalAmount, saudaCount: saudaIds.length });

    const agg = floorToMoneyStep;
    return {
      inward_slip_pass_id: ispId,
      financial_year: ispFinancialYear,
      calculation_policy_id: ispPolicyId,
      total_lots: totalLots,
      total_bags: totalBags,
      total_weight: totalWeight,
      base_amount: agg(totalBaseAmount),
      ...(totalDanaDeductionKg > 0
        ? {
            dana_deduction_kg: totalDanaDeductionKg,
            dana_deduction_amount: agg(totalDanaDeductionAmount),
            amount_after_dana: agg(totalAmountAfterDana),
          }
        : {}),
      cash_discount_amount: agg(totalCashDiscountAmount),
      amount_after_discount: agg(totalAmountAfterDiscount),
      broker_commission_amount: agg(totalBrokerCommissionAmount),
      amount_after_commission: agg(totalAmountAfterCommission),
      transportation_cost: agg(totalTransportationCost),
      amount_after_transportation: agg(totalAmountAfterTransportation),
      igst_amount: agg(totalIgstAmount),
      igst_percentage: igstPercentage,
      final_total_amount: agg(totalFinalAmount),
      net_payable: agg(totalFinalAmount),
      isp_details: [ispDetails],
      saudas: saudaBreakdowns,
    };
  }

  /**
   * Kaanta-only purchase overview: ISPs with ≥1 kaanta for this sauda, metrics from kaanta-linked lots only.
   * Response omits sauda metadata (computed internally from sauda commercial fields).
   */
  async getKaantaPurchaseOverview(saudaId: string, godownId?: string): Promise<KaantaPurchaseOverview> {
    const saudaQuery = `
      SELECT s.id, s.sauda_type, s.rice_category, s.rice_type, s.rice_length_id, s.rice_code_id, s.rate, s.broker_id,
             s.broker_commission, s.broker_commission_type, s.cash_discount, s.cash_discount_type,
             s.quantity, s.received_until_now, s.completion_percentage, s.purchaser_id, s.status, s.sauda_date,
             rl.name AS rice_length_name
      FROM saudas s
      LEFT JOIN rice_lengths rl ON rl.rice_length_id = s.rice_length_id
      WHERE s.id = $1
    `;
    const saudaResult = await db.query(saudaQuery, [saudaId]);
    if (saudaResult.rows.length === 0) {
      throw new Error('Sauda not found');
    }
    const sauda = saudaResult.rows[0];
    const calculationPolicyId = resolveCalculationPolicyId(sauda.sauda_date);

    const lotsParams: unknown[] = [saudaId];
    let lotsQuery = `
      SELECT l.id, l.lot_number, l.sauda_id, l.rice_type, l.no_of_bags, l.bag_weight, l.total_weight,
             l.bill_weight, l.received_weight, l.rate, l.amount, l.inward_slip_pass_created_at
      FROM inward_slip_lots l
      INNER JOIN kaantas k ON k.sauda_id = l.sauda_id AND l.lot_number = 'LOT-' || k.kaanta_id
      WHERE l.sauda_id = $1
    `;
    if (godownId) {
      lotsQuery += ` AND l.godown_id = $2 AND k.godown_id = $2`;
      lotsParams.push(godownId);
    }
    lotsQuery += ` ORDER BY l.lot_number`;
    const kaantaLotsResult = await db.query(lotsQuery, lotsParams);
    const kaantaLots = kaantaLotsResult.rows;

    const ispParams: unknown[] = [saudaId];
    let ispOverviewQuery = `
      SELECT isp.id, isp.slip_number, isp.date, isp.party_name, isp.transporter_id, isp.transportation_cost,
             MAX(v.vehicle_number) AS vehicle_number,
             COUNT(DISTINCT k.id)::int AS kaanta_count,
             COUNT(DISTINCT l.id)::int AS lot_count
      FROM inward_slip_passes isp
      INNER JOIN kaantas k ON k.inward_slip_pass_id = isp.id AND k.sauda_id = $1
    `;
    if (godownId) {
      ispOverviewQuery += ` AND k.godown_id = $2 AND isp.godown_id = $2`;
      ispParams.push(godownId);
    }
    ispOverviewQuery += `
      LEFT JOIN vehicles v ON v.id = isp.vehicle_id
      LEFT JOIN inward_slip_lots l ON l.sauda_id = k.sauda_id AND l.lot_number = 'LOT-' || k.kaanta_id
    `;
    if (godownId) {
      ispOverviewQuery += ` AND l.godown_id = $2`;
    }
    ispOverviewQuery += `
      GROUP BY isp.id, isp.slip_number, isp.date, isp.party_name, isp.transporter_id, isp.transportation_cost
      ORDER BY isp.date DESC
    `;

    const ispOverviewResult = await db.query(ispOverviewQuery, ispParams);
    const ispRows = ispOverviewResult.rows as Array<{
      id: string;
      slip_number: string;
      date: Date;
      party_name: string;
      transporter_id: string | null;
      transportation_cost: unknown;
      vehicle_number: string | null;
      kaanta_count: number;
      lot_count: number;
    }>;

    const transportationCost = ispRows.reduce(
      (sum, row) => sum + parseFloat(String(row.transportation_cost || '0')),
      0
    );
    const step = this.computeStepTotalsFromSaudaAndLots(
      sauda,
      kaantaLots,
      transportationCost,
      undefined,
      0,
      calculationPolicyId
    );

    const isps: KaantaIspOverviewRow[] = ispRows.map(row => ({
      id: row.id,
      slip_number: row.slip_number,
      date: row.date instanceof Date ? row.date.toISOString().split('T')[0] : String(row.date).split('T')[0],
      vehicle_number: row.vehicle_number,
      party_name: row.party_name,
      transporter_id: row.transporter_id,
      transportation_cost: row.transportation_cost != null ? parseFloat(String(row.transportation_cost)) : null,
      kaanta_count: row.kaanta_count,
      lot_count: row.lot_count,
    }));

    const totalKaantas = ispRows.reduce((sum, r) => sum + r.kaanta_count, 0);

    const summary: KaantaMetricSummary = {
      total_isps: ispRows.length,
      total_kaantas: totalKaantas,
      total_lots: step.totalLots,
      total_bags: step.totalBags,
      total_weight_kg: step.totalWeight,
      base_amount: step.baseAmount,
      ...(step.danaDeductionAmount > 0
        ? {
            dana_deduction_amount: step.danaDeductionAmount,
            amount_after_dana: step.amountAfterDana,
          }
        : {}),
      cash_discount_amount: step.cashDiscountAmount,
      amount_after_discount: step.amountAfterDiscount,
      broker_commission_amount: step.brokerCommissionAmount,
      amount_after_commission: step.amountAfterCommission,
      transportation_cost: step.transportationCost,
      amount_after_transportation: step.amountAfterTransportation,
      net_payable: step.netPayable,
    };

    logger.info('Kaanta purchase overview calculated', { saudaId, netPayable: summary.net_payable, ispCount: isps.length });

    return { summary, isps };
  }

  /**
   * Kaanta + lots for one ISP under a sauda (drill-down). Omits sauda metadata in the response.
   */
  async getKaantaPurchaseIspDetail(saudaId: string, ispId: string, godownId?: string): Promise<KaantaPurchaseIspDetail> {
    const ispQuery = `
      SELECT isp.id, isp.godown_id, isp.slip_number, isp.date, v.vehicle_number, isp.party_name,
             isp.transporter_id, isp.transportation_cost
      FROM inward_slip_passes isp
      LEFT JOIN vehicles v ON v.id = isp.vehicle_id
      WHERE isp.id = $1
    `;
    const ispResult = await db.query(ispQuery, [ispId]);
    if (ispResult.rows.length === 0) {
      throw new Error('Inward slip pass not found');
    }
    const isp = ispResult.rows[0];
    if (godownId && isp.godown_id !== godownId) {
      throw new Error('Inward slip pass not found');
    }

    const checkParams: unknown[] = [saudaId, ispId];
    let kaantaExistsQuery = `SELECT 1 FROM kaantas WHERE sauda_id = $1 AND inward_slip_pass_id = $2`;
    if (godownId) {
      kaantaExistsQuery += ` AND godown_id = $3`;
      checkParams.push(godownId);
    }
    kaantaExistsQuery += ` LIMIT 1`;
    const existsResult = await db.query(kaantaExistsQuery, checkParams);
    if (existsResult.rows.length === 0) {
      throw new Error('No kaanta for this inward slip pass under this sauda');
    }

    const kaParams: unknown[] = [saudaId, ispId];
    let kaQuery = `
      SELECT id, kaanta_id, full_truck_weight, empty_truck_weight, kaanta_weight, said_sent_weight,
             bag_weight, no_of_bags, bag_type, khaali_kaanta_parchi_url, bhara_kaanta_parchi_url
      FROM kaantas
      WHERE sauda_id = $1 AND inward_slip_pass_id = $2
    `;
    if (godownId) {
      kaQuery += ` AND godown_id = $3`;
      kaParams.push(godownId);
    }
    kaQuery += ` ORDER BY created_at ASC`;
    const kaResult = await db.query(kaQuery, kaParams);

    const lotsParams: unknown[] = [saudaId, ispId];
    let lotsQuery = `
      SELECT l.id, l.lot_number, l.rice_type, l.no_of_bags, l.bag_weight, l.total_weight,
             l.bill_weight, l.received_weight, l.rate, l.amount, l.inward_slip_pass_created_at
      FROM inward_slip_lots l
      INNER JOIN kaantas k ON k.sauda_id = l.sauda_id AND l.lot_number = 'LOT-' || k.kaanta_id
      WHERE k.sauda_id = $1 AND k.inward_slip_pass_id = $2
    `;
    if (godownId) {
      lotsQuery += ` AND l.godown_id = $3 AND k.godown_id = $3`;
      lotsParams.push(godownId);
    }
    lotsQuery += ` ORDER BY l.lot_number`;
    const lotsResult = await db.query(lotsQuery, lotsParams);

    const header: KaantaIspDetailHeader = {
      id: isp.id,
      slip_number: isp.slip_number,
      date: isp.date instanceof Date ? isp.date.toISOString().split('T')[0] : String(isp.date).split('T')[0],
      vehicle_number: isp.vehicle_number,
      party_name: isp.party_name,
      transporter_id: isp.transporter_id,
      transportation_cost: isp.transportation_cost != null ? parseFloat(String(isp.transportation_cost)) : null,
      godown_id: isp.godown_id,
    };

    const kaantas: KaantaPurchaseKaantaRow[] = kaResult.rows.map((k: Record<string, unknown>) => ({
      id: k.id as string,
      kaanta_id: k.kaanta_id as string,
      full_truck_weight: parseFloat(String(k.full_truck_weight)),
      empty_truck_weight: parseFloat(String(k.empty_truck_weight)),
      kaanta_weight: k.kaanta_weight != null ? parseFloat(String(k.kaanta_weight)) : null,
      said_sent_weight: k.said_sent_weight != null ? parseFloat(String(k.said_sent_weight)) : null,
      bag_weight: parseFloat(String(k.bag_weight)),
      no_of_bags: parseInt(String(k.no_of_bags), 10),
      bag_type: String(k.bag_type),
      khaali_kaanta_parchi_url: (k.khaali_kaanta_parchi_url as string) ?? null,
      bhara_kaanta_parchi_url: (k.bhara_kaanta_parchi_url as string) ?? null,
    }));

    const lots: KaantaPurchaseLotRow[] = lotsResult.rows.map((l: Record<string, unknown>) => ({
      id: l.id as string,
      lot_number: l.lot_number as string,
      rice_type: (l.rice_type as RiceType | null) ?? null,
      no_of_bags: parseInt(String(l.no_of_bags || '0'), 10),
      bag_weight: l.bag_weight != null ? parseFloat(String(l.bag_weight)) : null,
      total_weight: l.total_weight != null ? parseFloat(String(l.total_weight)) : null,
      bill_weight: parseFloat(String(l.bill_weight)),
      received_weight: parseFloat(String(l.received_weight)),
      rate: parseFloat(String(l.rate)),
      amount: l.amount != null ? parseFloat(String(l.amount)) : null,
      inward_slip_pass_created_at: l.inward_slip_pass_created_at
        ? new Date(l.inward_slip_pass_created_at as string | Date).toISOString()
        : null,
    }));

    logger.info('Kaanta purchase ISP detail retrieved', { saudaId, ispId, kaantaCount: kaantas.length });

    return { isp: header, kaantas, lots };
  }

  /**
   * Purchase saudas for this broker: computed broker_commission_amount per sauda (via getSaudaSummary)
   * and sum. Optional godown_id scopes lots/ISPs like GET /purchase-summary/sauda/:id?godown_id=
   * Each line includes purchaser party, ISPs linked via kaantas, and payment advices for the sauda or those ISPs.
   * Default status filter is `completed` (payable purchase brokerage). Pass status to override
   * (draft|active|completed|cancelled). Cancelled are excluded unless status=cancelled.
   */
  async getBrokerCommissionSummary(
    brokerId: string,
    options?: {
      godownId?: string;
      status?: string;
      fromDate?: string;
      toDate?: string;
    }
  ): Promise<BrokerCommissionSummary> {
    const conditions: string[] = ['broker_id = $1'];
    const params: unknown[] = [brokerId];
    let n = 2;

    // Payable purchase brokerage defaults to completed only.
    const statusFilter = options?.status?.trim() || 'completed';
    conditions.push(`status = $${n++}`);
    params.push(statusFilter);
    if (options?.fromDate) {
      conditions.push(`sauda_date >= $${n++}::date`);
      params.push(options.fromDate);
    }
    if (options?.toDate) {
      conditions.push(`sauda_date <= $${n++}::date`);
      params.push(options.toDate);
    }

    const listQuery = `
      SELECT id, sauda_date, status, purchaser_id,
             broker_commission, broker_commission_type
      FROM saudas
      WHERE ${conditions.join(' AND ')}
      ORDER BY sauda_date DESC NULLS LAST, created_at DESC
    `;
    const listResult = await db.query<{
      id: string;
      sauda_date: Date | null;
      status: string;
      purchaser_id: string;
      broker_commission: unknown;
      broker_commission_type: string | null;
    }>(listQuery, params);
    const rows = listResult.rows;

    const purchaserIds = [...new Set(rows.map((r) => r.purchaser_id))];
    const partyByPurchaserId = new Map<string, BrokerCommissionParty>();

    if (purchaserIds.length > 0) {
      const vendorResult = await db.query<{
        id: string;
        business_name: string;
        gst_number: string | null;
      }>(
        `
        SELECT id, business_name, business_details->>'gst_number' AS gst_number
        FROM vendors
        WHERE id = ANY($1::uuid[])
      `,
        [purchaserIds]
      );
      for (const v of vendorResult.rows) {
        partyByPurchaserId.set(v.id, {
          purchaser_id: v.id,
          business_name: v.business_name ?? null,
          gst_number: v.gst_number?.trim() || null,
        });
      }
    }

    type LineBuild = {
      row: (typeof rows)[0];
      summary: PurchaseSummary | null;
      ispIds: Set<string>;
      computationError: string | null;
    };
    const lineBuilds: LineBuild[] = [];
    const allSaudaIds: string[] = [];
    const allIspIds = new Set<string>();

    for (const row of rows) {
      allSaudaIds.push(row.id);
      try {
        const summary = await this.getSaudaSummary(row.id, options?.godownId);
        const ispIds = new Set<string>();
        for (const isp of summary.isp_details ?? []) {
          ispIds.add(isp.id);
          allIspIds.add(isp.id);
        }
        lineBuilds.push({ row, summary, ispIds, computationError: null });
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Failed to compute purchase commission for this sauda';
        logger.warn('Broker commission summary skipped sauda computation', {
          brokerId,
          saudaId: row.id,
          error: message,
        });
        lineBuilds.push({
          row,
          summary: null,
          ispIds: new Set(),
          computationError: message,
        });
      }
    }

    type PaRow = {
      id: string;
      sr_number: string | null;
      amount: unknown;
      date_of_payment: Date | string;
      status: string;
      sauda_id: string | null;
      inward_slip_pass_id: string | null;
    };

    const paymentAdviceRows: PaRow[] = [];
    if (allSaudaIds.length > 0 || allIspIds.size > 0) {
      const saudaArr = allSaudaIds.length > 0 ? allSaudaIds : ([] as string[]);
      const ispArr = allIspIds.size > 0 ? [...allIspIds] : ([] as string[]);
      const paResult = await db.query<PaRow>(
        `
        SELECT id, sr_number, amount, date_of_payment, status, sauda_id, inward_slip_pass_id
        FROM payment_advices
        WHERE (
          cardinality($1::uuid[]) > 0 AND sauda_id IS NOT NULL AND sauda_id = ANY($1::uuid[])
        )
        OR (
          cardinality($2::uuid[]) > 0 AND inward_slip_pass_id IS NOT NULL AND inward_slip_pass_id = ANY($2::uuid[])
        )
        ORDER BY date_of_payment DESC NULLS LAST, created_at DESC
      `,
        [saudaArr, ispArr]
      );
      paymentAdviceRows.push(...paResult.rows);
    }

    const formatPaymentDate = (d: Date | string): string => {
      if (d instanceof Date) {
        return d.toISOString().split('T')[0];
      }
      return String(d).split('T')[0];
    };

    const lines: BrokerCommissionSummaryLine[] = [];
    let totalBrokerCommission = 0;

    for (const { row, summary, ispIds, computationError } of lineBuilds) {
      const details = summary?.sauda_details;
      const saudaDateStr =
        row.sauda_date instanceof Date
          ? row.sauda_date.toISOString().split('T')[0]
          : row.sauda_date
            ? String(row.sauda_date).split('T')[0]
            : null;

      const seenPaIds = new Set<string>();
      const payment_advices: BrokerCommissionPaymentAdviceRow[] = [];
      for (const pa of paymentAdviceRows) {
        const matchesSauda = pa.sauda_id === row.id;
        const matchesIsp =
          pa.inward_slip_pass_id != null && ispIds.has(pa.inward_slip_pass_id);
        if (!matchesSauda && !matchesIsp) continue;
        if (seenPaIds.has(pa.id)) continue;
        seenPaIds.add(pa.id);
        payment_advices.push({
          id: pa.id,
          sr_number: pa.sr_number,
          amount: parseFloat(String(pa.amount)),
          date_of_payment: formatPaymentDate(pa.date_of_payment),
          status: pa.status,
          sauda_id: pa.sauda_id,
          inward_slip_pass_id: pa.inward_slip_pass_id,
        });
      }

      const party = partyByPurchaserId.get(row.purchaser_id) ?? {
        purchaser_id: row.purchaser_id,
        business_name: null,
        gst_number: null,
      };

      const brokerCommissionAmount = summary?.broker_commission_amount ?? 0;
      const rowBrokerCommission =
        details?.broker_commission ??
        (row.broker_commission != null ? parseFloat(String(row.broker_commission)) : null);

      lines.push({
        sauda_id: row.id,
        sauda_display_id: summary?.sauda_display_id ?? formatSaudaDisplayId(row.id),
        sauda_date: saudaDateStr,
        status: details?.status ?? row.status,
        broker_commission: rowBrokerCommission,
        broker_commission_type:
          details?.broker_commission_type ?? row.broker_commission_type ?? 'percentage',
        amount_after_discount: summary?.amount_after_discount ?? 0,
        broker_commission_amount: brokerCommissionAmount,
        party,
        isps: summary?.isp_details ?? [],
        payment_advices,
        computation_error: computationError,
      });
      totalBrokerCommission += brokerCommissionAmount;
    }

    const salesEntries = await brokerCommissionEntryDAO.listByBrokerId(brokerId, {
      fromDate: options?.fromDate,
      toDate: options?.toDate,
    });

    const salesLines = salesEntries.map((e) => ({
      entry_id: e.id,
      sales_sauda_id: e.sales_sauda_id,
      order_number: e.order_number ?? null,
      invoice_dispatch_id: e.invoice_dispatch_id,
      invoice_number: e.invoice_number ?? null,
      credit_note_id: e.credit_note_id,
      credit_note_number: e.credit_note_number ?? null,
      entry_type: e.entry_type,
      broker_commission: e.commission_rate,
      broker_commission_type: e.commission_type,
      basis_quantity: e.basis_quantity,
      basis_sale_amount: e.basis_sale_amount,
      broker_commission_amount: e.commission_amount,
      status: e.status,
      party_name: e.party_name ?? null,
      created_at:
        e.created_at instanceof Date ? e.created_at.toISOString() : String(e.created_at),
    }));
    const salesTotal = floorToMoneyStep(
      salesLines.reduce((s, l) => s + Number(l.broker_commission_amount), 0)
    );
    const purchaseTotal = floorToMoneyStep(totalBrokerCommission);

    logger.info('Broker commission summary calculated', {
      brokerId,
      purchaseSaudaCount: lines.length,
      salesEntryCount: salesLines.length,
      purchaseTotal,
      salesTotal,
    });

    return {
      broker_id: brokerId,
      purchase: {
        lines,
        total_broker_commission: purchaseTotal,
      },
      sales: {
        lines: salesLines,
        total_broker_commission: salesTotal,
      },
      total_broker_commission: floorToMoneyStep(purchaseTotal + salesTotal),
      lines,
      period_from: options?.fromDate ?? null,
      period_to: options?.toDate ?? null,
    };
  }
}

export const purchaseSummaryDAO = new PurchaseSummaryDAO();

