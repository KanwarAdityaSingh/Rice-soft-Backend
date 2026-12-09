import { Router } from 'express';
import { inwardSlipPassController } from '../controllers/inward-slip-pass.controller';
import { authenticate } from '../middleware/auth.middleware';
import { auditLog } from '../middleware/audit.middleware';
import { documentUpload } from '../middleware/upload.middleware';

const router = Router();

/**
 * @route   POST /api/v1/inward-slip-passes/extract-purchase-bill
 * @desc    Extract purchase bill fields via AI and verify against ISP form context
 * @access  Private
 * @body    file: image (required), inward_slip_pass_id, party_name, vehicle_id, transporter_id, sauda_ids (optional)
 */
router.post(
  '/extract-purchase-bill',
  authenticate,
  documentUpload.single('file'),
  inwardSlipPassController.extractPurchaseBill.bind(inwardSlipPassController)
);

/**
 * @route   POST /api/v1/inward-slip-passes/extract-bilti
 * @desc    Extract bilti / LR fields and verify consignor, consignee, vehicle
 * @access  Private
 */
router.post(
  '/extract-bilti',
  authenticate,
  documentUpload.single('file'),
  inwardSlipPassController.extractBilti.bind(inwardSlipPassController)
);

/**
 * @route   GET /api/v1/inward-slip-passes
 * @desc    Get all inward slip passes
 * @access  Private
 * @query   sauda_id: UUID
 */
router.get('/', authenticate, inwardSlipPassController.getAll.bind(inwardSlipPassController));

/**
 * @route   GET /api/v1/inward-slip-passes/:id
 * @desc    Get inward slip pass by ID
 * @access  Private
 */
router.get('/:id', authenticate, inwardSlipPassController.getById.bind(inwardSlipPassController));

/**
 * @route   POST /api/v1/inward-slip-passes
 * @desc    Create new inward slip pass
 * @access  Private
 */
router.post(
  '/',
  authenticate,
  auditLog('CREATE', 'inward_slip_passes'),
  inwardSlipPassController.create.bind(inwardSlipPassController)
);

/**
 * @route   PUT /api/v1/inward-slip-passes/:id
 * @desc    Update inward slip pass
 * @access  Private
 */
router.put(
  '/:id',
  authenticate,
  auditLog('UPDATE', 'inward_slip_passes'),
  inwardSlipPassController.update.bind(inwardSlipPassController)
);

/**
 * @route   PATCH /api/v1/inward-slip-passes/:id/status
 * @desc    Update inward slip pass status
 * @access  Private
 */
router.patch(
  '/:id/status',
  authenticate,
  auditLog('UPDATE', 'inward_slip_passes'),
  inwardSlipPassController.updateStatus.bind(inwardSlipPassController)
);

/**
 * @route   POST /api/v1/inward-slip-passes/:id/upload-other-bill
 * @desc    Upload other bill with custom name (image or PDF)
 * @access  Private
 * @body    name: string (required), file: File (required)
 */
router.post(
  '/:id/upload-other-bill',
  authenticate,
  documentUpload.single('file'),
  auditLog('UPDATE', 'inward_slip_passes'),
  inwardSlipPassController.uploadOtherBill.bind(inwardSlipPassController)
);

/**
 * @route   DELETE /api/v1/inward-slip-passes/:id/delete-other-bill
 * @desc    Delete other bill by URL
 * @access  Private
 * @body    url: string (required)
 */
router.delete(
  '/:id/delete-other-bill',
  authenticate,
  auditLog('UPDATE', 'inward_slip_passes'),
  inwardSlipPassController.deleteOtherBill.bind(inwardSlipPassController)
);

/**
 * @route   POST /api/v1/inward-slip-passes/:id/upload-purchase-bill
 * @desc    Upload purchase bill (image or PDF)
 * @access  Private
 */
router.post(
  '/:id/upload-purchase-bill',
  authenticate,
  documentUpload.single('file'),
  auditLog('UPDATE', 'inward_slip_passes'),
  inwardSlipPassController.uploadPurchaseBill.bind(inwardSlipPassController)
);

/**
 * @route   POST /api/v1/inward-slip-passes/:id/upload-bilti
 * @desc    Upload bilti (image or PDF)
 * @access  Private
 */
router.post(
  '/:id/upload-bilti',
  authenticate,
  documentUpload.single('file'),
  auditLog('UPDATE', 'inward_slip_passes'),
  inwardSlipPassController.uploadBilti.bind(inwardSlipPassController)
);

/**
 * @route   POST /api/v1/inward-slip-passes/:id/upload-eway-bill
 * @desc    Upload e-way bill (image or PDF)
 * @access  Private
 */
router.post(
  '/:id/upload-eway-bill',
  authenticate,
  documentUpload.single('file'),
  auditLog('UPDATE', 'inward_slip_passes'),
  inwardSlipPassController.uploadEwayBill.bind(inwardSlipPassController)
);

/**
 * @route   DELETE /api/v1/inward-slip-passes/:id
 * @desc    Delete inward slip pass
 * @access  Private
 */
router.delete(
  '/:id',
  authenticate,
  auditLog('DELETE', 'inward_slip_passes'),
  inwardSlipPassController.delete.bind(inwardSlipPassController)
);

export default router;

