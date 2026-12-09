import { Response, NextFunction } from 'express';
import { inwardSlipPassDAO } from '../dao/inward-slip-pass.dao';
import { inwardSlipPassSaudaDAO } from '../dao/inward-slip-pass-sauda.dao';
import { saudaDAO } from '../dao/sauda.dao';
import { transporterDAO } from '../dao/transporter.dao';
import { vehicleDAO } from '../dao/vehicle.dao';
import { ResponseHandler } from '../utils/response';
import { parsePaginationQuery, toPaginatedResult } from '../utils/pagination';
import { parseSearchQuery } from '../utils/search';
import {
  validate,
  createInwardSlipPassSchema,
  updateInwardSlipPassSchema,
  extractPurchaseBillSchema,
  extractBiltiSchema,
  uuidSchema,
} from '../utils/validators';
import {
  purchaseBillExtractionService,
  buildPurchaseBillPrefill,
} from '../services/purchase-bill-extraction.service';
import { purchaseBillVerificationService } from '../services/purchase-bill-verification.service';
import { lrExtractionService } from '../services/lr-extraction.service';
import { biltiVerificationService } from '../services/bilti-verification.service';
import { purchaseBillExtractBodyFromRequest } from '../utils/purchase-bill-request';
import { logger } from '../utils/logger';
import {
  NotFoundError,
  ValidationError,
  ConflictError,
  InternalServerError,
} from '../utils/errors';
import { CreateInwardSlipPassDTO, UpdateInwardSlipPassDTO, InwardSlipPassResponse, InwardSlipStatus } from '../models/inward-slip-pass.model';
import { AuthRequest } from '../middleware/auth.middleware';
import { uploadToS3, validateFileSize, validateFileType } from '../utils/s3-upload';
import { appConfig } from '../config/app.config';
import { godownService } from '../services/godown.service';
import { inwardSlipPassService } from '../services/inward-slip-pass.service';
import { buildInwardSlipPassResponse } from '../utils/inward-slip-pass-response';

const DOCUMENT_VISION_IMAGE_MIME_TYPES = [
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/gif',
];

async function attemptPurchaseBillExtractionOnUpload(
  file: Express.Multer.File,
  context: {
    inward_slip_pass_id: string;
    party_name?: string;
    vehicle_id?: string | null;
    transporter_id?: string | null;
    sauda_ids?: string[];
  }
) {
  if (!appConfig.openai.purchaseBillExtractionEnabled) {
    return null;
  }
  if (!DOCUMENT_VISION_IMAGE_MIME_TYPES.includes(file.mimetype)) {
    return null;
  }
  try {
    const extraction = await purchaseBillExtractionService.extractPurchaseBillFromImage(
      file.buffer,
      file.mimetype
    );
    const verification = await purchaseBillVerificationService.verifyPurchaseBillExtraction(
      extraction,
      {
        inward_slip_pass_id: context.inward_slip_pass_id,
        party_name: context.party_name,
        vehicle_id: context.vehicle_id ?? undefined,
        transporter_id: context.transporter_id ?? undefined,
        sauda_ids: context.sauda_ids,
      }
    );
    return {
      prefill: buildPurchaseBillPrefill(extraction),
      extraction,
      verification,
      needs_review: verification.needs_review,
    };
  } catch (error) {
    logger.warn('Purchase bill extraction on upload failed; continuing without it', {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

async function attemptBiltiExtractionOnUpload(
  file: Express.Multer.File,
  context: {
    inward_slip_pass_id: string;
    party_name?: string;
    vehicle_id?: string | null;
  }
) {
  if (!appConfig.openai.lrExtractionEnabled) {
    return null;
  }
  if (!DOCUMENT_VISION_IMAGE_MIME_TYPES.includes(file.mimetype)) {
    return null;
  }
  try {
    const extraction = await lrExtractionService.extractLrDetailsFromImage(
      file.buffer,
      file.mimetype
    );
    const verification = await biltiVerificationService.verifyBiltiExtraction(extraction, {
      inward_slip_pass_id: context.inward_slip_pass_id,
      party_name: context.party_name,
      vehicle_id: context.vehicle_id ?? undefined,
    });
    return {
      extraction,
      verification,
      needs_review: verification.needs_review,
    };
  } catch (error) {
    logger.warn('Bilti extraction on upload failed; continuing without it', {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

function biltiContextFromExtractBody(
  body: ReturnType<typeof purchaseBillExtractBodyFromRequest>
): {
  inward_slip_pass_id?: string;
  party_name?: string;
  vehicle_id?: string;
} {
  return {
    inward_slip_pass_id: body.inward_slip_pass_id,
    party_name: body.party_name,
    vehicle_id: body.vehicle_id,
  };
}

export class InwardSlipPassController {
  async getAll(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const saudaId = req.query.sauda_id as string | undefined;
      const godownId = req.query.godown_id as string | undefined;
      const { page, limit, offset } = parsePaginationQuery(req.query);
      const search = parseSearchQuery(req.query);

      const { rows, total } = await inwardSlipPassDAO.findAll(
        saudaId,
        godownId,
        { limit, offset },
        search
      );

      const saudaIdsByPass = await inwardSlipPassSaudaDAO.getLinkedSaudaIdsByPassIds(
        rows.map((pass) => pass.id)
      );

      const items: InwardSlipPassResponse[] = rows.map((pass) =>
        buildInwardSlipPassResponse(pass, saudaIdsByPass.get(pass.id) ?? [])
      );

      return ResponseHandler.success(res, toPaginatedResult(items, total, page, limit));
    } catch (error) {
      next(error);
    }
  }

  async getById(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const id = validate<string>(uuidSchema, req.params.id);

      const inwardSlipPass = await inwardSlipPassDAO.findById(id);
      if (!inwardSlipPass) {
        throw new NotFoundError('Inward slip pass not found');
      }

      const saudaIds = await inwardSlipPassSaudaDAO.getLinkedSaudaIds(id);

      return ResponseHandler.success(
        res,
        buildInwardSlipPassResponse(inwardSlipPass, saudaIds)
      );
    } catch (error) {
      next(error);
    }
  }

  async create(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const inwardSlipPassData = validate<CreateInwardSlipPassDTO>(createInwardSlipPassSchema, req.body);
      await godownService.assertActive(inwardSlipPassData.godown_id);

      // Validate vehicle exists
      const vehicle = await vehicleDAO.findById(inwardSlipPassData.vehicle_id);
      if (!vehicle) {
        throw new NotFoundError('Vehicle not found');
      }

      // Validate saudas exist if provided
      if (inwardSlipPassData.sauda_ids && inwardSlipPassData.sauda_ids.length > 0) {
        for (const saudaId of inwardSlipPassData.sauda_ids) {
          const sauda = await saudaDAO.findById(saudaId);
          if (!sauda) {
            throw new NotFoundError(`Sauda not found: ${saudaId}`);
          }
        }
      }

      // Validate transporter if provided
      if (inwardSlipPassData.transporter_id) {
        const transporter = await transporterDAO.findById(inwardSlipPassData.transporter_id);
        if (!transporter) {
          throw new NotFoundError('Transporter not found');
        }
      }

      // Set created_by from authenticated user
      if (req.user) {
        inwardSlipPassData.created_by = req.user.userId;
      }

      // Extract sauda_ids before creating (they're not part of the table)
      const saudaIds = inwardSlipPassData.sauda_ids || [];
      delete (inwardSlipPassData as any).sauda_ids;

      // Create inward slip pass
      let inwardSlipPass;
      try {
        inwardSlipPass = await inwardSlipPassDAO.create(inwardSlipPassData);
      } catch (dbError: any) {
        // Check for database constraint violations
        if (dbError?.code === '23505') {
          throw new ConflictError('An inward slip pass with this information already exists');
        }
        if (dbError?.code === '23503') {
          throw new ValidationError('Invalid reference: vehicle or transporter does not exist');
        }
        throw new InternalServerError('Failed to create inward slip pass. Please try again.');
      }

      // Link saudas if provided
      if (saudaIds.length > 0) {
        try {
          await inwardSlipPassSaudaDAO.linkSaudas(inwardSlipPass.id, saudaIds);
        } catch (linkError: any) {
          // If linking fails, we should ideally rollback the ISP creation
          // For now, log the error and provide a clear message
          throw new InternalServerError('Failed to link saudas to inward slip pass. Please try again.');
        }
      }

      const linkedSaudaIds = await inwardSlipPassSaudaDAO.getLinkedSaudaIds(inwardSlipPass.id);

      return ResponseHandler.created(
        res,
        buildInwardSlipPassResponse(inwardSlipPass, linkedSaudaIds),
        'Inward slip pass created successfully'
      );
    } catch (error) {
      next(error);
    }
  }

  async update(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const id = validate<string>(uuidSchema, req.params.id);
      
      const inwardSlipPassData = validate<UpdateInwardSlipPassDTO>(updateInwardSlipPassSchema, req.body);
      if (inwardSlipPassData.godown_id) {
        await godownService.assertActive(inwardSlipPassData.godown_id);
      }

      // Check if inward slip pass exists
      const existingPass = await inwardSlipPassDAO.findById(id);
      if (!existingPass) {
        throw new NotFoundError('Inward slip pass not found');
      }

      // Validate saudas if provided
      if (inwardSlipPassData.sauda_ids !== undefined) {
        for (const saudaId of inwardSlipPassData.sauda_ids) {
          const sauda = await saudaDAO.findById(saudaId);
          if (!sauda) {
            throw new NotFoundError(`Sauda not found: ${saudaId}`);
          }
        }
      }

      // Validate transporter if provided
      if (inwardSlipPassData.transporter_id) {
        const transporter = await transporterDAO.findById(inwardSlipPassData.transporter_id);
        if (!transporter) {
          throw new NotFoundError('Transporter not found');
        }
      }

      // Set updated_by from authenticated user
      if (req.user) {
        inwardSlipPassData.updated_by = req.user.userId;
      }

      // Extract sauda_ids before updating (they're not part of the table)
      const saudaIds = inwardSlipPassData.sauda_ids;
      delete (inwardSlipPassData as any).sauda_ids;

      let inwardSlipPass;
      try {
        inwardSlipPass = await inwardSlipPassDAO.update(id, inwardSlipPassData);
        if (!inwardSlipPass) {
          throw new NotFoundError('Inward slip pass not found after update');
        }
      } catch (dbError: any) {
        if (dbError instanceof NotFoundError) {
          throw dbError;
        }
        // Check for database constraint violations
        if (dbError?.code === '23505') {
          throw new ConflictError('An inward slip pass with this information already exists');
        }
        if (dbError?.code === '23503') {
          throw new ValidationError('Invalid reference: vehicle or transporter does not exist');
        }
        throw new InternalServerError('Failed to update inward slip pass. Please try again.');
      }

      // Update linked saudas if sauda_ids was provided
      if (saudaIds !== undefined) {
        try {
          // Replace all existing links with the new array
          await inwardSlipPassSaudaDAO.unlinkAllSaudas(id);
          if (saudaIds.length > 0) {
            await inwardSlipPassSaudaDAO.linkSaudas(id, saudaIds);
          }
        } catch (linkError: any) {
          throw new InternalServerError('Failed to update sauda links. Please try again.');
        }
      }

      const linkedSaudaIds = await inwardSlipPassSaudaDAO.getLinkedSaudaIds(id);

      return ResponseHandler.success(
        res,
        buildInwardSlipPassResponse(inwardSlipPass, linkedSaudaIds),
        'Inward slip pass updated successfully'
      );
    } catch (error) {
      next(error);
    }
  }

  async updateStatus(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const id = validate<string>(uuidSchema, req.params.id);
      const { status } = req.body;

      if (!status || !['pending', 'completed'].includes(status)) {
        throw new ValidationError('Invalid status. Must be one of: pending, completed');
      }

      const inwardSlipPass = await inwardSlipPassDAO.update(id, { 
        status: status as InwardSlipStatus,
        updated_by: req.user?.userId 
      });

      if (!inwardSlipPass) {
        throw new NotFoundError('Inward slip pass not found');
      }

      const saudaIds = await inwardSlipPassSaudaDAO.getLinkedSaudaIds(id);

      return ResponseHandler.success(
        res,
        buildInwardSlipPassResponse(inwardSlipPass, saudaIds),
        'Inward slip pass status updated successfully'
      );
    } catch (error) {
      next(error);
    }
  }

  async uploadOtherBill(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const id = validate<string>(uuidSchema, req.params.id);
      const { name } = req.body;

      if (!req.file) {
        throw new ValidationError('File is required');
      }

      if (!name || typeof name !== 'string' || name.trim() === '') {
        throw new ValidationError('Bill name is required');
      }

      // Validate file type (images and PDFs)
      validateFileType(req.file.mimetype, ['image/jpeg', 'image/png', 'image/jpg', 'image/gif', 'application/pdf']);

      // Validate file size (max 10MB)
      validateFileSize(req.file.size, 10);

      // Get current ISP to access existing other_bills
      const currentISP = await inwardSlipPassDAO.findById(id);
      if (!currentISP) {
        throw new NotFoundError('Inward slip pass not found');
      }

      // Upload to S3
      let uploadResult;
      try {
        uploadResult = await uploadToS3(
          req.file.buffer,
          req.file.originalname,
          appConfig.aws.s3.inwardSlipBillsFolder
        );
      } catch (uploadError: any) {
        throw new InternalServerError('Failed to upload file. Please try again.');
      }

      // Add new bill to other_bills array
      const newBill = {
        name: name.trim(),
        url: uploadResult.url,
        uploaded_at: new Date().toISOString(),
      };

      const updatedOtherBills = [...(currentISP.other_bills || []), newBill];

      // Update inward slip pass with the new bill added to other_bills
      let inwardSlipPass;
      try {
        inwardSlipPass = await inwardSlipPassDAO.update(id, {
          other_bills: updatedOtherBills,
          updated_by: req.user?.userId,
        });

        if (!inwardSlipPass) {
          throw new NotFoundError('Inward slip pass not found');
        }
      } catch (dbError: any) {
        if (dbError instanceof NotFoundError) {
          throw dbError;
        }
        throw new InternalServerError('Failed to update inward slip pass with bill. Please try again.');
      }

      return ResponseHandler.success(res, { bill: newBill }, 'Other bill uploaded successfully');
    } catch (error) {
      next(error);
    }
  }

  async deleteOtherBill(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const id = validate<string>(uuidSchema, req.params.id);
      const { url } = req.body;

      if (!url || typeof url !== 'string') {
        throw new ValidationError('Bill URL is required');
      }

      // Get current ISP to access existing other_bills
      const currentISP = await inwardSlipPassDAO.findById(id);
      if (!currentISP) {
        throw new NotFoundError('Inward slip pass not found');
      }

      // Remove bill from other_bills array
      const updatedOtherBills = (currentISP.other_bills || []).filter(
        (bill) => bill.url !== url
      );

      // Check if bill was actually removed
      if (updatedOtherBills.length === (currentISP.other_bills || []).length) {
        throw new NotFoundError('Bill not found in other bills');
      }

      // Update inward slip pass with the bill removed from other_bills
      const inwardSlipPass = await inwardSlipPassDAO.update(id, {
        other_bills: updatedOtherBills,
        updated_by: req.user?.userId,
      });

      if (!inwardSlipPass) {
        throw new NotFoundError('Inward slip pass not found');
      }

      return ResponseHandler.success(res, { other_bills: inwardSlipPass.other_bills }, 'Other bill deleted successfully');
    } catch (error) {
      next(error);
    }
  }

  async extractPurchaseBill(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      if (!req.file) {
        throw new ValidationError('File is required');
      }

      validateFileSize(req.file.size, 10);
      validateFileType(req.file.mimetype, DOCUMENT_VISION_IMAGE_MIME_TYPES);

      const formContext = purchaseBillExtractBodyFromRequest(req);
      validate(extractPurchaseBillSchema, formContext);

      if (formContext.inward_slip_pass_id) {
        const isp = await inwardSlipPassDAO.findById(formContext.inward_slip_pass_id);
        if (!isp) {
          throw new NotFoundError('Inward slip pass not found');
        }
      }

      for (const saudaId of formContext.sauda_ids) {
        validate<string>(uuidSchema, saudaId);
        const sauda = await saudaDAO.findById(saudaId);
        if (!sauda) {
          throw new NotFoundError(`Sauda not found: ${saudaId}`);
        }
      }

      const extraction = await purchaseBillExtractionService.extractPurchaseBillFromImage(
        req.file.buffer,
        req.file.mimetype
      );

      const verification = await purchaseBillVerificationService.verifyPurchaseBillExtraction(
        extraction,
        formContext
      );

      return ResponseHandler.success(
        res,
        {
          prefill: buildPurchaseBillPrefill(extraction),
          extraction,
          verification,
          needs_review: verification.needs_review,
        },
        'Purchase bill extracted successfully'
      );
    } catch (error) {
      next(error);
    }
  }

  async uploadPurchaseBill(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const id = validate<string>(uuidSchema, req.params.id);

      if (!req.file) {
        throw new ValidationError('File is required');
      }

      validateFileSize(req.file.size, 10);
      validateFileType(req.file.mimetype, ['image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'application/pdf']);

      const existingIsp = await inwardSlipPassDAO.findById(id);
      if (!existingIsp) {
        throw new NotFoundError('Inward slip pass not found');
      }

      let uploadResult;
      try {
        uploadResult = await uploadToS3(
          req.file.buffer,
          req.file.originalname,
          appConfig.aws.s3.purchaseBillsFolder
        );
      } catch (uploadError: any) {
        throw new InternalServerError('Failed to upload purchase bill. Please try again.');
      }

      const linkedSaudaIds = await inwardSlipPassSaudaDAO.getLinkedSaudaIds(id);
      const purchaseBillAnalysis = await attemptPurchaseBillExtractionOnUpload(req.file, {
        inward_slip_pass_id: id,
        party_name: existingIsp.party_name,
        vehicle_id: existingIsp.vehicle_id,
        transporter_id: existingIsp.transporter_id,
        sauda_ids: linkedSaudaIds,
      });

      const updateData: UpdateInwardSlipPassDTO = {
        updated_by: req.user?.userId,
        bill_pdf_url: uploadResult.url,
      };

      // Manual multipart fields take precedence; otherwise persist OCR prefill on upload.
      const bodyBillNumber =
        typeof req.body.bill_number === 'string' ? req.body.bill_number.trim() : '';
      const bodyBillDate =
        typeof req.body.bill_date === 'string' ? req.body.bill_date.trim() : '';

      if (bodyBillNumber) {
        updateData.bill_number = bodyBillNumber;
      } else if (purchaseBillAnalysis?.prefill.bill_number) {
        updateData.bill_number = purchaseBillAnalysis.prefill.bill_number;
      }

      if (bodyBillDate) {
        updateData.bill_date = bodyBillDate;
      } else if (purchaseBillAnalysis?.prefill.bill_date) {
        updateData.bill_date = purchaseBillAnalysis.prefill.bill_date;
      }

      if (purchaseBillAnalysis) {
        updateData.purchase_bill_needs_review = purchaseBillAnalysis.needs_review;
        updateData.purchase_bill_analysis = purchaseBillAnalysis;
      } else if (!DOCUMENT_VISION_IMAGE_MIME_TYPES.includes(req.file.mimetype)) {
        updateData.purchase_bill_needs_review = null;
        updateData.purchase_bill_analysis = null;
      }

      let inwardSlipPass;
      try {
        inwardSlipPass = await inwardSlipPassDAO.update(id, updateData);

        if (!inwardSlipPass) {
          throw new NotFoundError('Inward slip pass not found');
        }
      } catch (dbError: any) {
        if (dbError instanceof NotFoundError) {
          throw dbError;
        }
        throw new InternalServerError('Failed to update inward slip pass with purchase bill. Please try again.');
      }

      return ResponseHandler.success(
        res,
        {
          url: uploadResult.url,
          ...buildInwardSlipPassResponse(inwardSlipPass, linkedSaudaIds),
        },
        'Purchase bill uploaded successfully'
      );
    } catch (error) {
      next(error);
    }
  }

  async extractBilti(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      if (!req.file) {
        throw new ValidationError('File is required');
      }

      validateFileSize(req.file.size, 10);
      validateFileType(req.file.mimetype, DOCUMENT_VISION_IMAGE_MIME_TYPES);

      const formBody = purchaseBillExtractBodyFromRequest(req);
      const context = biltiContextFromExtractBody(formBody);
      validate(extractBiltiSchema, context);

      if (context.inward_slip_pass_id) {
        const isp = await inwardSlipPassDAO.findById(context.inward_slip_pass_id);
        if (!isp) {
          throw new NotFoundError('Inward slip pass not found');
        }
      }

      const extraction = await lrExtractionService.extractLrDetailsFromImage(
        req.file.buffer,
        req.file.mimetype
      );

      const verification = await biltiVerificationService.verifyBiltiExtraction(extraction, context);

      return ResponseHandler.success(
        res,
        {
          extraction,
          verification,
          needs_review: verification.needs_review,
        },
        'Bilti extracted successfully'
      );
    } catch (error) {
      next(error);
    }
  }

  async uploadBilti(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const id = validate<string>(uuidSchema, req.params.id);

      if (!req.file) {
        throw new ValidationError('File is required');
      }

      validateFileSize(req.file.size, 10);
      validateFileType(req.file.mimetype, ['image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'application/pdf']);

      const existingIsp = await inwardSlipPassDAO.findById(id);
      if (!existingIsp) {
        throw new NotFoundError('Inward slip pass not found');
      }

      let uploadResult;
      try {
        uploadResult = await uploadToS3(
          req.file.buffer,
          req.file.originalname,
          appConfig.aws.s3.biltiFolder
        );
      } catch (uploadError: any) {
        throw new InternalServerError('Failed to upload bilti. Please try again.');
      }

      const biltiAnalysis = await attemptBiltiExtractionOnUpload(req.file, {
        inward_slip_pass_id: id,
        party_name: existingIsp.party_name,
        vehicle_id: existingIsp.vehicle_id,
      });

      const isPdf = req.file.mimetype === 'application/pdf';
      const updateData: UpdateInwardSlipPassDTO = {
        updated_by: req.user?.userId,
      };

      if (isPdf) {
        updateData.bilti_pdf_url = uploadResult.url;
      } else {
        updateData.bilti_image_url = uploadResult.url;
      }

      let inwardSlipPass;
      try {
        inwardSlipPass = await inwardSlipPassDAO.update(id, updateData);

        if (!inwardSlipPass) {
          throw new NotFoundError('Inward slip pass not found');
        }
      } catch (dbError: any) {
        if (dbError instanceof NotFoundError) {
          throw dbError;
        }
        throw new InternalServerError('Failed to update inward slip pass with bilti. Please try again.');
      }

      return ResponseHandler.success(
        res,
        {
          url: uploadResult.url,
          ...(biltiAnalysis
            ? {
                extraction: biltiAnalysis.extraction,
                verification: biltiAnalysis.verification,
                needs_review: biltiAnalysis.needs_review,
                bilti_analysis: biltiAnalysis,
              }
            : {}),
        },
        'Bilti uploaded successfully'
      );
    } catch (error) {
      next(error);
    }
  }

  async uploadEwayBill(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const id = validate<string>(uuidSchema, req.params.id);
      const { eway_bill_number } = req.body;

      if (!req.file) {
        throw new ValidationError('File is required');
      }

      validateFileSize(req.file.size, 10);
      validateFileType(req.file.mimetype, ['image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'application/pdf']);

      let uploadResult;
      try {
        uploadResult = await uploadToS3(
          req.file.buffer,
          req.file.originalname,
          appConfig.aws.s3.ewayBillsFolder
        );
      } catch (uploadError: any) {
        throw new InternalServerError('Failed to upload e-way bill. Please try again.');
      }

      let inwardSlipPass;
      try {
        inwardSlipPass = await inwardSlipPassDAO.update(id, {
          eway_bill_number: eway_bill_number || null,
          eway_bill_url: uploadResult.url,
          updated_by: req.user?.userId,
        });

        if (!inwardSlipPass) {
          throw new NotFoundError('Inward slip pass not found');
        }
      } catch (dbError: any) {
        if (dbError instanceof NotFoundError) {
          throw dbError;
        }
        throw new InternalServerError('Failed to update inward slip pass with e-way bill. Please try again.');
      }

      return ResponseHandler.success(res, { url: uploadResult.url }, 'E-way bill uploaded successfully');
    } catch (error) {
      next(error);
    }
  }

  async delete(req: AuthRequest, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const id = validate<string>(uuidSchema, req.params.id);

      const inwardSlipPass = await inwardSlipPassDAO.findById(id);
      if (!inwardSlipPass) {
        throw new NotFoundError('Inward slip pass not found');
      }

      try {
        await inwardSlipPassService.deleteById(id);
      } catch (dbError: unknown) {
        if (dbError instanceof NotFoundError || dbError instanceof ConflictError) {
          throw dbError;
        }
        const err = dbError as { code?: string };
        if (err?.code === '23503') {
          throw new ConflictError(
            'Cannot delete inward slip pass. It is still referenced by another record (e.g. payment or foreign link).'
          );
        }
        throw new InternalServerError('Failed to delete inward slip pass. Please try again.');
      }

      return ResponseHandler.success(res, null, 'Inward slip pass deleted successfully');
    } catch (error) {
      next(error);
    }
  }


}

export const inwardSlipPassController = new InwardSlipPassController();

