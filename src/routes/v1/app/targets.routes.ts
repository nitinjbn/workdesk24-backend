import { Router } from 'express';
import targetController from '../../../modules/targets/controllers/target.controller';

const router = Router();

router.post('/dailyTargetsHistory', targetController.appDailyHistory.bind(targetController));
router.post('/monthlyTargetsHistory', targetController.appMonthlyHistory.bind(targetController));

export default router;
