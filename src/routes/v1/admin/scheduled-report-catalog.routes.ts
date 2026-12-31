import { Router } from 'express';
import type { AuthRequest } from '../../../shared/types/auth.types';
import controller from '../../../modules/reporting/controllers/scheduled-report-catalog.controller';
import scheduleController from '../../../modules/reporting/controllers/scheduled-report-schedule.controller';
import executionController from '../../../modules/reporting/controllers/scheduled-report-execution.controller';

const router = Router();

router.use((req: AuthRequest, res, next) => {
  if (req.context?.isAdminUser !== true) {
    res.status(403).json({ success: false, message: 'Full administrator access is required.', data: null });
    return;
  }
  next();
});
router.post('/report-schedules/report-types/list', controller.listEnabled);
router.post('/report-schedules/save', scheduleController.save);
router.post('/report-schedules/list', scheduleController.list);
router.post('/report-schedules/get', scheduleController.get);
router.post('/report-schedules/updateStatus', scheduleController.status);
router.post('/report-schedules/delete', scheduleController.remove);
router.post('/report-schedules/recipients/save', scheduleController.saveRecipient);
router.post('/report-schedules/recipients/updateStatus', scheduleController.recipientStatus);
router.post('/report-schedules/recipients/delete', scheduleController.removeRecipient);
router.post('/report-schedules/executions/list', executionController.list);
router.post('/report-schedules/executions/get', executionController.get);
router.post('/report-schedules/executions/retry', executionController.retry);

export default router;
