import { Response, NextFunction } from 'express';
import { gstr1Service } from '../services/gstr1/gstr1.service';
import { ResponseHandler } from '../utils/response';
import { AuthRequest } from '../middleware/auth.middleware';
import { validate, gstr1DispatchDetailsQuerySchema, gstr1PeriodQuerySchema } from '../utils/validators';
import type { Gstr1DetailSection } from '../services/gstr1/gstr1.detail';
import type { ExempBucket } from '../services/gstr1/gstr1.types';

export class Gstr1Controller {
  async preview(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const { gstin, month } = validate<{ gstin: string; month: string }>(
        gstr1PeriodQuerySchema,
        req.query
      );
      const data = await gstr1Service.preview(gstin, month);
      return ResponseHandler.success(res, data, 'GSTR-1 preview generated');
    } catch (error) {
      next(error);
    }
  }

  async exportWorkbook(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const { gstin, month } = validate<{ gstin: string; month: string }>(
        gstr1PeriodQuerySchema,
        req.query
      );
      const { buffer, filename } = await gstr1Service.exportWorkbook(gstin, month);
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      return res.send(buffer);
    } catch (error) {
      next(error);
    }
  }

  async dispatchDetails(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const q = validate<{
        gstin: string;
        month: string;
        section: Gstr1DetailSection;
        exemp_bucket?: ExempBucket;
        hsn?: string;
      }>(gstr1DispatchDetailsQuerySchema, req.query);
      const data = await gstr1Service.dispatchDetails({
        gstin: q.gstin,
        month: q.month,
        section: q.section,
        exemp_bucket: q.exemp_bucket,
        hsn: q.hsn,
      });
      return ResponseHandler.success(res, data, 'GSTR-1 dispatch details');
    } catch (error) {
      next(error);
    }
  }

  async sellerGstins(_req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const gstins = await gstr1Service.sellerGstins();
      return ResponseHandler.success(res, { gstins }, 'Seller GSTINs listed');
    } catch (error) {
      next(error);
    }
  }
}

export const gstr1Controller = new Gstr1Controller();