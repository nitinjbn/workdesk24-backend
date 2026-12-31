import { Router } from 'express';
import type { AuthRequest } from '../../../shared/types/auth.types';
import controller from '../../../modules/notifications/controllers/whatsapp.controller';

const router = Router();

router.use((req: AuthRequest, res, next) => {
  if (process.env.WHATSAPP_ENABLED !== 'true') {
    res.status(503).json({ success: false, message: 'WhatsApp integration is not enabled.', data: null });
    return;
  }
  if (req.context?.isAdminUser !== true) {
    res.status(403).json({ success: false, message: 'Full administrator access is required.', data: null });
    return;
  }
  next();
});

router.post('/configuration/save', controller.saveConfiguration);
router.post('/configuration/get', controller.getConfiguration);
router.post('/configuration/test', controller.testConfiguration);
router.post('/configuration/disconnect', controller.disconnectConfiguration);
router.post('/templates/sync', controller.syncTemplates);
router.post('/templates/list', controller.listTemplates);
router.post('/templates/get', controller.getTemplate);
router.post('/templates/update', controller.updateTemplate);
router.post('/messages/send', controller.sendMessage);
router.post('/messages/list', controller.listMessages);
router.post('/messages/get', controller.getMessage);
router.post('/messages/retry', controller.retryMessage);

export default router;
