import { Router } from 'express';
import { BeatPlanController } from '../../../modules/staff/controllers/beat-plan.controller';

const router = Router();
const controller = new BeatPlanController('admin');

router.post('/create', controller.handle('create'));
router.post('/list', controller.handle('list'));
router.post('/detail', controller.handle('detail'));
router.post('/update', controller.handle('update'));
router.post('/pause', controller.handle('pause'));
router.post('/resume', controller.handle('resume'));
router.post('/cancel', controller.handle('cancel'));
router.post('/schedules/add', controller.handle('scheduleAdd'));
router.post('/schedules/update', controller.handle('scheduleUpdate'));
router.post('/schedules/set-enabled', controller.handle('scheduleEnabled'));
router.post('/schedules/delete', controller.handle('scheduleDelete'));
router.post('/customers/add', controller.handle('customersAdd'));
router.post('/customers/remove', controller.handle('customersRemove'));
router.post('/customers/list', controller.handle('customersList'));
router.post('/areas/add', controller.handle('areasAdd'));
router.post('/areas/remove', controller.handle('areasRemove'));
router.post('/areas/list', controller.handle('areasList'));

export default router;
