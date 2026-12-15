import { Response, NextFunction } from 'express';
import { AuthRequest } from '../middleware/auth.middleware';
import { ResponseHandler } from '../utils/response';
import { validate } from '../utils/validators';
import {
  distributorCouponRedeemService,
  DistributorRedeemConfirmRequest,
  DistributorRedeemSelection,
} from '../services/distributor-coupon-redeem.service';
import {
  distributorRedeemConfirmSchema,
  distributorRedeemInvoiceListQuerySchema,
  distributorRedeemPartyListQuerySchema,
  distributorRedeemPreviewSchema,
  distributorSettlementListQuerySchema,
} from '../utils/coupon.validators';
import { parsePaginationQuery } from '../utils/pagination';
import { parseSearchQuery } from '../utils/search';

export class DistributorCouponRedeemController {
  async listInvoices(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const query = validate<{
        search?: string;
        q?: string;
        page?: number;
        limit?: number;
      }>(distributorRedeemInvoiceListQuerySchema, req.query);
      const { page, limit } = parsePaginationQuery(query);
      const result = await distributorCouponRedeemService.listInvoices({
        search: parseSearchQuery(query),
        page,
        limit,
      });
      return ResponseHandler.success(res, result);
    } catch (error) {
      next(error);
    }
  }

  async listParties(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const query = validate<{
        search?: string;
        q?: string;
        page?: number;
        limit?: number;
      }>(distributorRedeemPartyListQuerySchema, req.query);
      const { page, limit } = parsePaginationQuery(query);
      const result = await distributorCouponRedeemService.listParties({
        search: parseSearchQuery(query),
        page,
        limit,
      });
      return ResponseHandler.success(res, result);
    } catch (error) {
      next(error);
    }
  }

  async listPartySerialBounds(
    req: AuthRequest,
    res: Response,
    next: NextFunction
  ): Promise<Response | void> {
    try {
      const salesPartyId = String(req.query.sales_party_id ?? '');
      if (!salesPartyId) {
        return ResponseHandler.error(res, 'sales_party_id is required', 400);
      }
      const result = await distributorCouponRedeemService.listPartySerialBounds(salesPartyId);
      return ResponseHandler.success(res, result);
    } catch (error) {
      next(error);
    }
  }

  async listPartyCandidates(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const salesPartyId = String(req.query.sales_party_id ?? '');
      if (!salesPartyId) {
        return ResponseHandler.error(res, 'sales_party_id is required', 400);
      }
      const result = await distributorCouponRedeemService.listPartyCandidates(salesPartyId);
      return ResponseHandler.success(res, result);
    } catch (error) {
      next(error);
    }
  }

  async listCandidates(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const invoiceDispatchId = String(req.query.invoice_dispatch_id ?? '');
      if (!invoiceDispatchId) {
        return ResponseHandler.error(res, 'invoice_dispatch_id is required', 400);
      }
      const result = await distributorCouponRedeemService.listCandidates(invoiceDispatchId);
      return ResponseHandler.success(res, result);
    } catch (error) {
      next(error);
    }
  }

  async preview(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const body = validate<{
        invoice_dispatch_id?: string;
        sales_party_id?: string;
        selection: DistributorRedeemSelection;
      }>(distributorRedeemPreviewSchema, req.body);
      const result = await distributorCouponRedeemService.preview({
        invoice_dispatch_id: body.invoice_dispatch_id,
        sales_party_id: body.sales_party_id,
        selection: body.selection,
      });
      return ResponseHandler.success(res, result, 'Distributor redeem preview');
    } catch (error) {
      next(error);
    }
  }

  async confirm(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const body = validate<DistributorRedeemConfirmRequest>(distributorRedeemConfirmSchema, req.body);
      const result = await distributorCouponRedeemService.confirm(body, req.user?.userId, {
        ip: req.ip,
        userAgent: req.headers['user-agent'],
      });
      return ResponseHandler.created(res, result, 'Distributor redeem completed');
    } catch (error) {
      next(error);
    }
  }

  async listSettlements(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const query = validate<{
        search?: string;
        q?: string;
        fromDate?: string;
        toDate?: string;
        page?: number;
        limit?: number;
      }>(distributorSettlementListQuerySchema, req.query);
      const { page, limit } = parsePaginationQuery(query);
      const result = await distributorCouponRedeemService.listSettlements({
        search: parseSearchQuery(query),
        fromDate: query.fromDate,
        toDate: query.toDate,
        page,
        limit,
      });
      return ResponseHandler.success(res, result);
    } catch (error) {
      next(error);
    }
  }

  async getSettlement(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const bulkRef = decodeURIComponent(String(req.params.bulkPaymentReference ?? ''));
      const result = await distributorCouponRedeemService.getSettlement(bulkRef);
      return ResponseHandler.success(res, result);
    } catch (error) {
      next(error);
    }
  }
}

export const distributorCouponRedeemController = new DistributorCouponRedeemController();