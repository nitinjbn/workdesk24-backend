import { Router } from 'express';
import areaController from '../../../modules/area-management/controllers/area.controller';

const router = Router();

router.post('/list', areaController.handle('appList'));

export default router;
