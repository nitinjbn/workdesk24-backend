import { Router } from 'express';
import targetController from '../../../modules/targets/controllers/target.controller';

const router = Router();
router.post('/create', targetController.create.bind(targetController));
router.post('/update', targetController.update.bind(targetController));
router.post('/list', targetController.list.bind(targetController));
router.post('/detail', targetController.detail.bind(targetController));
router.post('/delete', targetController.delete.bind(targetController));

export default router;
