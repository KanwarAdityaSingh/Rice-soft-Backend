import { Router } from 'express';
import { rateListTermsController } from '../controllers/rate-list-terms.controller';
import { authenticate } from '../middleware/auth.middleware';

const router = Router();

router.use(authenticate);

router.get(
  '/terms-and-conditions',
  rateListTermsController.get.bind(rateListTermsController)
);
router.put(
  '/terms-and-conditions',
  rateListTermsController.update.bind(rateListTermsController)
);

export default router;
