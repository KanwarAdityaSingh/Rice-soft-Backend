import { Response, NextFunction } from 'express';
import { replenishmentService } from '../services/replenishment.service';
import { ResponseHandler } from '../utils/response';
import { parsePaginationQuery, toPaginatedResult } from '../utils/pagination';
import { AuthRequest } from '../middleware/auth.middleware';
import {
  validate,
  uuidSchema,
  replenishmentPreviewSchema,
  createReplenishmentPlanSchema,
  replaceTruckSizesSchema,
  replenishmentStockQuerySchema,
  replenishmentLedgerQuerySchema,
  replenishmentStockVoucherQuerySchema,
} from '../utils/validators';
import { replenishmentStockVoucherService } from '../services/replenishment-stock-voucher.service';
import { ValidationError } from '../utils/errors';
import type {
  CreateReplenishmentPlanDTO,
  ReplenishmentPlanDetail,
  ReplenishmentPreviewRequest,
  TruckSizeConfigInput,
} from '../models/replenishment.model';
import type { ReplenishmentPlanStatus } from '../constants/replenishment';
import { REPLENISHMENT_PLAN_STATUSES } from '../constants/replenishment';
import type { InventoryLedgerSourceType } from '../models/inventory-ledger.model';

function iso(d: Date | string | null): string | null {
  if (!d) return null;
  return d instanceof Date ? d.toISOString() : d;
}

function serializePlan(plan: ReplenishmentPlanDetail['plan']) {
  return {
    ...plan,
    created_at: iso(plan.created_at),
    updated_at: iso(plan.updated_at),
    committed_at: iso(plan.committed_at),
  };
}

function serializePlanDetail(detail: ReplenishmentPlanDetail) {
  return {
    ...detail,
    plan: serializePlan(detail.plan),
  };
}

function actorId(req: AuthRequest): string | null {
  return req.user?.userId ?? null;
}

/** Calendar date YYYY-MM-DD in Asia/Kolkata. */
function istCalendarDate(d = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d);
}

function defaultStockVoucherQueryDates(query: Record<string, unknown>): Record<string, unknown> {
  const from = query.from_date;
  const to = query.to_date;
  const hasFrom = from != null && String(from).trim() !== '';
  const hasTo = to != null && String(to).trim() !== '';
  if (hasFrom && hasTo) {
    return query;
  }
  const today = istCalendarDate();
  const monthStart = `${today.slice(0, 8)}01`;
  return { ...query, from_date: monthStart, to_date: today };
}

export class ReplenishmentController {
  async getTruckSizes(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const includeInactive = req.query.include_inactive === 'true';
      const sizes = await replenishmentService.listTruckSizes(!includeInactive);
      return ResponseHandler.success(
        res,
        sizes.map((s) => ({
          ...s,
          created_at: iso(s.created_at),
          updated_at: iso(s.updated_at),
        }))
      );
    } catch (error) {
      next(error);
    }
  }

  async putTruckSizes(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const data = validate<{ sizes: TruckSizeConfigInput[] }>(replaceTruckSizesSchema, req.body);
      const sizes = await replenishmentService.replaceTruckSizes(data.sizes);
      return ResponseHandler.success(res, sizes, 'Truck sizes updated');
    } catch (error) {
      next(error);
    }
  }

  async getStock(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const { godown_id: godownId, brand_id: brandId } = validate<{
        godown_id: string;
        brand_id?: string;
      }>(replenishmentStockQuerySchema, req.query);
      const data = await replenishmentService.getStock(godownId, brandId);
      return ResponseHandler.success(res, data);
    } catch (error) {
      next(error);
    }
  }

  async getStockVoucher(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const query = validate<{
        godown_id: string;
        from_date: string;
        to_date: string;
        product_id?: string;
        packaging_id?: string;
      }>(replenishmentStockVoucherQuerySchema, defaultStockVoucherQueryDates({ ...req.query }));
      const data = await replenishmentStockVoucherService.getStockVoucher({
        godown_id: query.godown_id,
        from_date: query.from_date,
        to_date: query.to_date,
        product_id: query.product_id,
        packaging_id: query.packaging_id,
      });
      return ResponseHandler.success(res, data);
    } catch (error) {
      next(error);
    }
  }

  async getLedger(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const query = validate<{
        godown_id: string;
        product_id?: string;
        source_type?: InventoryLedgerSourceType;
        from_date?: string;
        to_date?: string;
        date_basis?: 'document' | 'created_at';
      }>(replenishmentLedgerQuerySchema, { ...req.query, godown_id: req.query.godown_id });
      const { page, limit, offset } = parsePaginationQuery(req.query);
      const { rows, total } = await replenishmentService.getLedger({
        godown_id: query.godown_id,
        product_id: query.product_id,
        source_type: query.source_type,
        from_date: query.from_date,
        to_date: query.to_date,
        date_basis: query.date_basis,
        limit,
        offset,
      });
      return ResponseHandler.success(res, toPaginatedResult(rows, total, page, limit));
    } catch (error) {
      next(error);
    }
  }

  async preview(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const data = validate<ReplenishmentPreviewRequest>(replenishmentPreviewSchema, req.body);
      const preview = await replenishmentService.preview(data);
      return ResponseHandler.success(res, preview);
    } catch (error) {
      next(error);
    }
  }

  async createPlan(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const data = validate<CreateReplenishmentPlanDTO>(createReplenishmentPlanSchema, req.body);
      const plan = await replenishmentService.createPlan(data, actorId(req));
      return ResponseHandler.created(res, serializePlanDetail(plan), 'Replenishment plan saved');
    } catch (error) {
      next(error);
    }
  }

  async listPlans(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const godownId = req.query.godown_id as string | undefined;
      if (godownId) validate<string>(uuidSchema, godownId);
      const statusRaw = req.query.status as string | undefined;
      let status: ReplenishmentPlanStatus | undefined;
      if (statusRaw) {
        if (!(REPLENISHMENT_PLAN_STATUSES as readonly string[]).includes(statusRaw)) {
          throw new ValidationError('Invalid plan status');
        }
        status = statusRaw as ReplenishmentPlanStatus;
      }
      const { page, limit, offset } = parsePaginationQuery(req.query);
      const { rows, total } = await replenishmentService.listPlans({
        godown_id: godownId,
        status,
        limit,
        offset,
      });
      return ResponseHandler.success(
        res,
        toPaginatedResult(rows.map(serializePlan), total, page, limit)
      );
    } catch (error) {
      next(error);
    }
  }

  async getPlan(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const id = validate<string>(uuidSchema, req.params.id);
      const plan = await replenishmentService.getPlan(id);
      return ResponseHandler.success(res, serializePlanDetail(plan));
    } catch (error) {
      next(error);
    }
  }

  async commitPlan(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const id = validate<string>(uuidSchema, req.params.id);
      const plan = await replenishmentService.commitPlan(id, actorId(req));
      return ResponseHandler.success(res, serializePlanDetail(plan), 'Replenishment plan committed');
    } catch (error) {
      next(error);
    }
  }

  async cancelPlan(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const id = validate<string>(uuidSchema, req.params.id);
      const plan = await replenishmentService.cancelPlan(id);
      return ResponseHandler.success(res, serializePlanDetail(plan), 'Replenishment plan cancelled');
    } catch (error) {
      next(error);
    }
  }
}

export const replenishmentController = new ReplenishmentController();
