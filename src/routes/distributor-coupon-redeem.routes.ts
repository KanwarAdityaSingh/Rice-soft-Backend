import { Router } from 'express';
import { authenticate } from '../middleware/auth.middleware';
import { distributorCouponRedeemController } from '../controllers/distributor-coupon-redeem.controller';

const router = Router();

router.use(authenticate);

router.get(
  '/invoices',
  distributorCouponRedeemController.listInvoices.bind(distributorCouponRedeemController)
);
router.get(
  '/parties',
  distributorCouponRedeemController.listParties.bind(distributorCouponRedeemController)
);
router.get(
  '/party-serial-bounds',
  distributorCouponRedeemController.listPartySerialBounds.bind(distributorCouponRedeemController)
);
router.get(
  '/party-candidates',
  distributorCouponRedeemController.listPartyCandidates.bind(distributorCouponRedeemController)
);
router.get(
  '/candidates',
  distributorCouponRedeemController.listCandidates.bind(distributorCouponRedeemController)
);
router.post('/preview', distributorCouponRedeemController.preview.bind(distributorCouponRedeemController));
router.post('/confirm', distributorCouponRedeemController.confirm.bind(distributorCouponRedeemController));
router.get(
  '/settlements',
  distributorCouponRedeemController.listSettlements.bind(distributorCouponRedeemController)
);
router.get(
  '/settlements/:bulkPaymentReference',
  distributorCouponRedeemController.getSettlement.bind(distributorCouponRedeemController)
);

export default router;