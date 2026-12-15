import { Router } from 'express';
import { debitNoteController } from '../controllers/debit-note.controller';
import { authenticate } from '../middleware/auth.middleware';
import { auditLog } from '../middleware/audit.middleware';

const router = Router();

router.get('/', authenticate, debitNoteController.getAll.bind(debitNoteController));
router.get('/:id', authenticate, debitNoteController.getById.bind(debitNoteController));
router.post(
  '/',
  authenticate,
  auditLog('CREATE', 'debit_notes'),
  debitNoteController.create.bind(debitNoteController)
);
router.put(
  '/:id',
  authenticate,
  auditLog('UPDATE', 'debit_notes'),
  debitNoteController.update.bind(debitNoteController)
);
router.post(
  '/:id/confirm',
  authenticate,
  auditLog('UPDATE', 'debit_notes'),
  debitNoteController.confirm.bind(debitNoteController)
);
router.post(
  '/:id/cancel',
  authenticate,
  auditLog('UPDATE', 'debit_notes'),
  debitNoteController.cancel.bind(debitNoteController)
);

export default router;