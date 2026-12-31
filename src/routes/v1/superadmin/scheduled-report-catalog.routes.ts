import { Router } from 'express';
import controller from '../../../modules/reporting/controllers/scheduled-report-catalog.controller';

const router = Router();

router.post('/report-schedules/report-types/list', controller.list);
router.post('/report-schedules/report-types/save', controller.save);
router.post('/report-schedules/settings/get', controller.settings);
router.post('/report-schedules/settings/save', controller.saveSettings);

export default router;
