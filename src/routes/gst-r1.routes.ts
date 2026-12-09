import { Router } from 'express';
import { gstr1Controller } from '../controllers/gstr1.controller';
import { authenticate } from '../middleware/auth.middleware';
import { requireAdmin } from '../middleware/admin.middleware';

const router = Router();

/**
 * @route   GET /api/v1/gst-r1/seller-gstins
 * @desc    Distinct godown GSTINs for return picker
 * @access  Admin
 */
router.get(
  '/seller-gstins',
  authenticate,
  requireAdmin,
  gstr1Controller.sellerGstins.bind(gstr1Controller)
);

/**
 * @route   GET /api/v1/gst-r1/preview?gstin=&month=YYYY-MM
 * @desc    Four GSTR-1 summary tables (exemp, hsn b2b/b2c, docs)
 * @access  Admin
 */
router.get(
  '/preview',
  authenticate,
  requireAdmin,
  gstr1Controller.preview.bind(gstr1Controller)
);

/**
 * @route   GET /api/v1/gst-r1/dispatch-details?gstin=&month=&section=&exemp_bucket=&hsn=
 * @desc    Drill-down: invoice dispatches behind summary tables (verification)
 * @access  Admin
 */
router.get(
  '/dispatch-details',
  authenticate,
  requireAdmin,
  gstr1Controller.dispatchDetails.bind(gstr1Controller)
);

/**
 * @route   GET /api/v1/gst-r1/export?gstin=&month=YYYY-MM
 * @desc    Excel workbook matching GST portal layout (4 sheets)
 * @access  Admin
 */
router.get(
  '/export',
  authenticate,
  requireAdmin,
  gstr1Controller.exportWorkbook.bind(gstr1Controller)
);

export default router;