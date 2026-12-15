import { Router } from 'express';
import hostSettingsController from '../../../modules/admin/controllers/host-settings.controller';

const router = Router();

router.post('/update', hostSettingsController.update.bind(hostSettingsController));

export default router;
