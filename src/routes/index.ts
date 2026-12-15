import { Router } from 'express';
import authRoutes from './auth.routes';
import userRoutes from './user.routes';
import salesmanRoutes from './salesman.routes';
import vendorRoutes from './vendor.routes';
import brokerRoutes from './broker.routes';
import leadRoutes from './lead.routes';
import leaderboardRoutes from './leaderboard.routes';
import documentRoutes from './document.routes';
import riceCodeRoutes from './rice-code.routes';
import riceLengthRoutes from './rice-length.routes';
import pincodeRoutes from './pincode.routes';
import bankRoutes from './bank.routes';
import transporterRoutes from './transporter.routes';
import vehicleRoutes from './vehicle.routes';
import saudaRoutes from './sauda.routes';
import inwardSlipPassRoutes from './inward-slip-pass.routes';
import lotRoutes from './lot.routes';
import kaantaRoutes from './kaanta.routes';
import purchaseSummaryRoutes from './purchase-summary.routes';
import paymentAdviceRoutes from './payment-advice.routes';
import saudaWeightVarianceRoutes from './sauda-weight-variance.routes';
import recipeRoutes from './recipe.routes';
import productRoutes from './product.routes';
import packagingRoutes from './packaging.routes';
import packagingVendorRoutes from './packaging-vendor.routes';
import brandRoutes from './brand.routes';
import packagingMaterialRoutes from './packaging-material.routes';
import packagingMaterialPurchaseRoutes from './packaging-material-purchase.routes';
import batchRoutes from './batch.routes';
import inventoryRoutes from './inventory.routes';
import salesPartyRoutes from './sales-party.routes';
import salesSaudaRoutes from './sales-sauda.routes';
import invoiceDispatchRoutes from './invoice-dispatch.routes';
import inventoryLedgerRoutes from './inventory-ledger.routes';
import creditNoteRoutes from './credit-note.routes';
import debitNoteRoutes from './debit-note.routes';
import suggestedRateRoutes from './suggested-rate.routes';
import rateListRoutes from './rate-list.routes';
import godownRoutes from './godown.routes';
import vendorSiteRoutes from './vendor-site.routes';
import salesPartySiteRoutes from './sales-party-site.routes';
import driverRoutes from './driver.routes';
import parameterRoutes from './parameter.routes';
import kycRoutes from './kyc.routes';
import couponAdminRoutes from './coupon-admin.routes';
import distributorCouponRedeemRoutes from './distributor-coupon-redeem.routes';
import couponPublicRoutes from './coupon-public.routes';
import couponAnalyticsRoutes from './coupon-analytics.routes';
import couponAllotmentRoutes from './coupon-allotment.routes';
import invoiceDispatchPublicRoutes from './invoice-dispatch-public.routes';
import expenseCategoryRoutes from './expense-category.routes';
import expenseRoutes from './expense.routes';
import replenishmentRoutes from './replenishment.routes';
import gstR1Routes from './gst-r1.routes';

const router = Router();

// Health check endpoint
router.get('/health', (_req, res) => {
  res.json({
    status: 'OK',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
  });
});

// API routes
router.use('/auth', authRoutes);
router.use('/users', userRoutes);
router.use('/salesmen', salesmanRoutes);
router.use('/vendors', vendorRoutes);
router.use('/brokers', brokerRoutes);
router.use('/leads', leadRoutes);
router.use('/leaderboard', leaderboardRoutes);
router.use('/documents', documentRoutes);
router.use('/riceCodes', riceCodeRoutes);
router.use('/riceLengths', riceLengthRoutes);
router.use('/pincode', pincodeRoutes);
router.use('/bank', bankRoutes);
router.use('/transporters', transporterRoutes);
router.use('/vehicles', vehicleRoutes);
router.use('/saudas', saudaRoutes);
router.use('/inward-slip-passes', inwardSlipPassRoutes);
router.use('/lots', lotRoutes);
router.use('/kaantas', kaantaRoutes);
router.use('/purchase-summary', purchaseSummaryRoutes);
router.use('/payment-advices', paymentAdviceRoutes);
router.use('/sauda-weight-variances', saudaWeightVarianceRoutes);
router.use('/recipes', recipeRoutes);
router.use('/products', productRoutes);
router.use('/packaging', packagingRoutes);
router.use('/packaging-vendors', packagingVendorRoutes);
router.use('/master-vendors', packagingVendorRoutes);
router.use('/brands', brandRoutes);
router.use('/packaging-materials', packagingMaterialRoutes);
router.use('/packaging-material-purchases', packagingMaterialPurchaseRoutes);
router.use('/batches', batchRoutes);
router.use('/inventory', inventoryRoutes);
router.use('/sales-parties', salesPartyRoutes);
router.use('/sales-saudas', salesSaudaRoutes);
router.use('/invoice-dispatches', invoiceDispatchRoutes);
router.use('/inventory-ledger', inventoryLedgerRoutes);
router.use('/credit-notes', creditNoteRoutes);
router.use('/debit-notes', debitNoteRoutes);
router.use('/suggested-rate', suggestedRateRoutes);
router.use('/rate-list', rateListRoutes);
router.use('/godowns', godownRoutes);
router.use('/sites', vendorSiteRoutes);
router.use('/sales-party-sites', salesPartySiteRoutes);
router.use('/drivers', driverRoutes);
router.use('/parameters', parameterRoutes);
router.use('/kyc', kycRoutes);
router.use('/coupons/admin', couponAdminRoutes);
router.use('/coupons/admin/distributorRedeem', distributorCouponRedeemRoutes);
router.use('/coupons/admin', couponAllotmentRoutes);
router.use('/coupons/public', couponPublicRoutes);
router.use('/public/invoice-dispatches', invoiceDispatchPublicRoutes);
router.use('/coupons/analytics', couponAnalyticsRoutes);
router.use('/expense-categories', expenseCategoryRoutes);
router.use('/expenses', expenseRoutes);
router.use('/replenishment', replenishmentRoutes);
router.use('/gst-r1', gstR1Routes);

export default router;

