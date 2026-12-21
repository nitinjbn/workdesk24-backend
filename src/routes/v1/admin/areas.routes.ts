import { Router } from 'express';
import areaController from '../../../modules/area-management/controllers/area.controller';

const router = Router();

router.post('/create', areaController.handle('create'));
router.post('/update', areaController.handle('update'));
router.post('/list', areaController.handle('list'));
router.post('/getAllAreas', areaController.handle('getAllAreas'));
router.post('/details', areaController.handle('details'));
router.post('/changeStatus', areaController.handle('changeStatus'));
router.post('/delete', areaController.handle('delete'));

export default router;
