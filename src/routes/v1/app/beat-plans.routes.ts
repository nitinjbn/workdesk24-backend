import { Router } from 'express';
import { BeatPlanController } from '../../../modules/staff/controllers/beat-plan.controller';

const router = Router();
const controller = new BeatPlanController('app');

router.post('/list', controller.handle('list'));
router.post('/detail', controller.handle('detail'));
router.post('/customers', controller.handle('applicableCustomers'));
//router.post('/customers/list', controller.handle('customersList'));
router.post('/areas/list', controller.handle('areasList'));

export default router;
