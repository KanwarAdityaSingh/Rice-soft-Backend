import { Response, NextFunction } from 'express';
import { debitNoteService } from '../services/debit-note.service';
import { ResponseHandler } from '../utils/response';
import { parsePaginationQuery, toPaginatedResult } from '../utils/pagination';
import { parseSearchQuery } from '../utils/search';
import {
  validate,
  createDebitNoteSchema,
  updateDebitNoteSchema,
  cancelDebitNoteSchema,
  uuidSchema,
} from '../utils/validators';
import { AuthRequest } from '../middleware/auth.middleware';
import { CreateDebitNoteRequest, UpdateDebitNoteRequest } from '../models/debit-note.model';
import { DEBIT_NOTE_STATUSES, DEBIT_NOTE_TYPES } from '../constants/debit-note';

function n(value: unknown): number {
  const parsed = parseFloat(String(value ?? ''));
  return Number.isFinite(parsed) ? parsed : 0;
}

function formatDebitNote(dn: Awaited<ReturnType<typeof debitNoteService.getById>>) {
  return {
    ...dn,
    debit_note_date:
      typeof dn.debit_note_date === 'string'
        ? dn.debit_note_date
        : dn.debit_note_date?.toISOString?.()?.split('T')[0] ?? null,
    taxable_amount: n(dn.taxable_amount),
    cgst_amount: n(dn.cgst_amount),
    sgst_amount: n(dn.sgst_amount),
    igst_amount: n(dn.igst_amount),
    total_debit_amount: n(dn.total_debit_amount),
    posted_at: dn.posted_at instanceof Date ? dn.posted_at.toISOString() : dn.posted_at ?? null,
    lines: dn.lines.map((line) => ({
      ...line,
      quantity: line.quantity != null ? n(line.quantity) : null,
      rate: line.rate != null ? n(line.rate) : null,
      gst_percent: line.gst_percent != null ? n(line.gst_percent) : null,
      taxable_amount: n(line.taxable_amount),
      cgst_amount: n(line.cgst_amount),
      sgst_amount: n(line.sgst_amount),
      igst_amount: n(line.igst_amount),
      final_amount: n(line.final_amount),
    })),
  };
}

export class DebitNoteController {
  async getAll(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const { page, limit } = parsePaginationQuery(req.query);
      const status = req.query.status as string | undefined;
      const debitNoteType = req.query.debit_note_type as string | undefined;
      const result = await debitNoteService.list({
        search: parseSearchQuery(req.query),
        status:
          status && (DEBIT_NOTE_STATUSES as readonly string[]).includes(status)
            ? (status as (typeof DEBIT_NOTE_STATUSES)[number])
            : undefined,
        debitNoteType:
          debitNoteType && (DEBIT_NOTE_TYPES as readonly string[]).includes(debitNoteType)
            ? (debitNoteType as (typeof DEBIT_NOTE_TYPES)[number])
            : undefined,
        invoiceDispatchId: req.query.invoice_dispatch_id as string | undefined,
        pagination: { limit, offset: (page - 1) * limit },
      });
      return ResponseHandler.success(
        res,
        toPaginatedResult(
          result.rows.map((row) => ({
            ...row,
            total_debit_amount: n(row.total_debit_amount),
          })),
          result.total,
          page,
          limit
        )
      );
    } catch (error) {
      next(error);
    }
  }

  async getById(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const id = validate<string>(uuidSchema, req.params.id);
      const dn = await debitNoteService.getById(id);
      return ResponseHandler.success(res, formatDebitNote(dn));
    } catch (error) {
      next(error);
    }
  }

  async create(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const body = validate<CreateDebitNoteRequest>(createDebitNoteSchema, req.body);
      const dn = await debitNoteService.create(body, req.user?.userId);
      return ResponseHandler.created(res, formatDebitNote(dn), 'Debit note created successfully');
    } catch (error) {
      next(error);
    }
  }

  async update(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const id = validate<string>(uuidSchema, req.params.id);
      const body = validate<UpdateDebitNoteRequest>(updateDebitNoteSchema, req.body);
      const dn = await debitNoteService.update(id, body, req.user?.userId);
      return ResponseHandler.success(res, formatDebitNote(dn), 'Debit note updated successfully');
    } catch (error) {
      next(error);
    }
  }

  async confirm(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const id = validate<string>(uuidSchema, req.params.id);
      const dn = await debitNoteService.confirm(id, req.user?.userId);
      return ResponseHandler.success(res, formatDebitNote(dn), 'Debit note posted successfully');
    } catch (error) {
      next(error);
    }
  }

  async cancel(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const id = validate<string>(uuidSchema, req.params.id);
      const body = validate<{ reason: string }>(cancelDebitNoteSchema, req.body);
      const dn = await debitNoteService.cancel(id, body.reason, req.user?.userId);
      return ResponseHandler.success(res, formatDebitNote(dn), 'Debit note cancelled successfully');
    } catch (error) {
      next(error);
    }
  }
}

export const debitNoteController = new DebitNoteController();