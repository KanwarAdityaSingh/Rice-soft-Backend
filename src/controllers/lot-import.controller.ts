import { Response, NextFunction } from 'express';
import { lotImportService } from '../services/lot-import/lot-import.service';
import { ResponseHandler } from '../utils/response';
import { AuthRequest } from '../middleware/auth.middleware';
import { ValidationError } from '../utils/errors';
import { validate, lotImportApplySchema } from '../utils/validators';
import type { LotImportApplyRequest } from '../services/lot-import/lot-import.types';

export class LotImportController {
  async exportWorkbook(_req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const buffer = await lotImportService.buildExportWorkbook();
      const stamp = new Date().toISOString().slice(0, 10);
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="lots-export-${stamp}.xlsx"`
      );
      return res.send(buffer);
    } catch (error) {
      next(error);
    }
  }

  async preview(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const file = req.file;
      if (!file?.buffer?.length) {
        throw new ValidationError('Upload a spreadsheet file (field name: file)');
      }
      const preview = await lotImportService.previewFromBuffer(file.buffer);
      return ResponseHandler.success(res, preview, 'Lot import preview generated');
    } catch (error) {
      next(error);
    }
  }

  async apply(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const body = validate<LotImportApplyRequest>(lotImportApplySchema, req.body);
      const result = await lotImportService.applyImport(body, req.user?.userId);
      return ResponseHandler.success(res, result, 'Lot import applied successfully');
    } catch (error) {
      next(error);
    }
  }
}

export const lotImportController = new LotImportController();