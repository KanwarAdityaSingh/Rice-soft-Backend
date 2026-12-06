import { Response, NextFunction } from 'express';
import { inwardSlipLotDAO } from '../dao/inward-slip-lot.dao';
import { saudaDAO } from '../dao/sauda.dao';
import { ResponseHandler } from '../utils/response';
import { parsePaginationQuery, toPaginatedResult } from '../utils/pagination';
import { parseSearchQuery } from '../utils/search';
import {
  validate,
  createLotSchema,
  updateLotSchema,
  uuidSchema,
} from '../utils/validators';
import { NotFoundError } from '../utils/errors';
import { UpdateInwardSlipLotDTO } from '../models/inward-slip-lot.model';
import { AuthRequest } from '../middleware/auth.middleware';
import { godownService } from '../services/godown.service';
import { resolveLotRiceFromSauda } from '../utils/lot-rice-from-sauda';
import { assertCanDeleteSerialNumber } from '../utils/sequential-serial';
import { toInwardSlipLotResponse, toInwardSlipLotResponsePlain } from '../utils/lot-response';

export class LotController {
  async getAll(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const saudaId = req.query.sauda_id as string | undefined;
      const godownId = req.query.godown_id as string | undefined;
      const { page, limit, offset } = parsePaginationQuery(req.query);
      const search = parseSearchQuery(req.query);

      const { rows, total } = await inwardSlipLotDAO.findAll(
        saudaId,
        godownId,
        { limit, offset },
        search
      );
      return ResponseHandler.success(
        res,
        toPaginatedResult(rows.map(toInwardSlipLotResponse), total, page, limit)
      );
    } catch (error) {
      next(error);
    }
  }

  async getById(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const id = validate<string>(uuidSchema, req.params.id);
      const lot = await inwardSlipLotDAO.findById(id);
      if (!lot) {
        throw new NotFoundError('Lot not found');
      }
      return ResponseHandler.success(res, toInwardSlipLotResponse(lot));
    } catch (error) {
      next(error);
    }
  }

  async create(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const lotPayload = validate(createLotSchema, req.body) as {
        sauda_id: string;
        godown_id: string;
        lot_number: string;
        no_of_bags: number;
        bag_weight?: number;
        bill_weight: number;
        received_weight: number;
        rate: number;
        created_by?: string;
      };

      const sauda = await saudaDAO.findById(lotPayload.sauda_id);
      if (!sauda) {
        throw new NotFoundError('Sauda not found');
      }
      await godownService.assertActive(lotPayload.godown_id);

      const riceSnapshot = resolveLotRiceFromSauda(sauda);

      if (req.user) {
        lotPayload.created_by = req.user.userId;
      }

      const created = await inwardSlipLotDAO.create({
        ...lotPayload,
        ...riceSnapshot,
      });
      const lot = await inwardSlipLotDAO.findById(created.id);

      return ResponseHandler.created(
        res,
        lot ? toInwardSlipLotResponse(lot) : toInwardSlipLotResponsePlain(created),
        'Lot created successfully'
      );
    } catch (error) {
      next(error);
    }
  }

  async update(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const id = validate<string>(uuidSchema, req.params.id);
      const lotData = validate<UpdateInwardSlipLotDTO>(updateLotSchema, req.body);

      const existingLot = await inwardSlipLotDAO.findById(id);
      if (!existingLot) {
        throw new NotFoundError('Lot not found');
      }

      if (req.user) {
        lotData.updated_by = req.user.userId;
      }
      if (lotData.godown_id !== undefined) {
        delete (lotData as { godown_id?: string }).godown_id;
      }

      const lot = await inwardSlipLotDAO.update(id, lotData);
      if (!lot) {
        throw new NotFoundError('Lot not found after update');
      }

      return ResponseHandler.success(res, toInwardSlipLotResponse(lot), 'Lot updated successfully');
    } catch (error) {
      next(error);
    }
  }

  async delete(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const id = validate<string>(uuidSchema, req.params.id);

      const lot = await inwardSlipLotDAO.findById(id);
      if (!lot) {
        throw new NotFoundError('Lot not found');
      }

      await assertCanDeleteSerialNumber('inward_slip_lots', Number(lot.serial_number));

      const deleted = await inwardSlipLotDAO.delete(id);
      if (!deleted) {
        throw new NotFoundError('Lot not found or could not be deleted');
      }

      return ResponseHandler.success(res, null, 'Lot deleted successfully');
    } catch (error) {
      next(error);
    }
  }
}

export const lotController = new LotController();
