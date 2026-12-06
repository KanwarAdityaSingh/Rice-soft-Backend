import { Response, NextFunction } from 'express';
import {
  rateListTermsService,
  toRateListTermsResponse,
} from '../services/rate-list-terms.service';
import { ResponseHandler } from '../utils/response';
import { validate, updateRateListTermsSchema } from '../utils/validators';
import { AuthRequest } from '../middleware/auth.middleware';
import { UpdateRateListTermsDTO } from '../models/rate-list-terms.model';

export class RateListTermsController {
  /** GET — current rate list disclaimer text */
  async get(_req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const row = await rateListTermsService.getDefault();
      return ResponseHandler.success(res, toRateListTermsResponse(row));
    } catch (error) {
      next(error);
    }
  }

  /** PUT — replace disclaimer text */
  async update(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const body = validate<UpdateRateListTermsDTO>(updateRateListTermsSchema, req.body);
      if (req.user) {
        body.updated_by = req.user.userId;
      }
      const row = await rateListTermsService.updateDefault(body);
      return ResponseHandler.success(
        res,
        toRateListTermsResponse(row),
        'Rate list terms updated successfully'
      );
    } catch (error) {
      next(error);
    }
  }
}

export const rateListTermsController = new RateListTermsController();
