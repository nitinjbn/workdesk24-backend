import { Router } from 'express';
import customerController from '../../../modules/master/controllers/customer.controller';

const router = Router();

router.post('/validateMobile', customerController.validateMobile.bind(customerController));

export default router;
