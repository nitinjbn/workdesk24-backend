import { Router } from 'express';
import multer from 'multer';
import customerController from '../../../modules/master/controllers/customer.controller';
import { supportHostScopeMiddleware } from '../../../shared/middleware/auth.middleware';

const router = Router();
const upload = multer({ storage: multer.memoryStorage() });

router.post(
  '/customers/addCustomerType',
  customerController.addCustomerType.bind(customerController)
);
router.post(
  '/customers/updateCustomerType',
  customerController.updateCustomerType.bind(customerController)
);
router.post(
  '/customers/getCustomerTypes',
  customerController.getCustomerTypes.bind(customerController)
);
router.post('/customers/getCustomers', customerController.getCustomers.bind(customerController));
router.post('/customers/validateMobile', customerController.validateMobile.bind(customerController));
router.post(
  '/customers/getAllCustomers',
  customerController.getAllCustomers.bind(customerController)
);
router.post(
  '/customers/getCustomerDetails',
  customerController.getCustomerDetails.bind(customerController)
);
router.post(
  '/customers/uploadMedia',
  upload.single('media'),
  supportHostScopeMiddleware,
  customerController.uploadMedia.bind(customerController)
);
router.post('/customers/deleteMedia', customerController.deleteMedia.bind(customerController));
router.post(
  '/customers/createCustomer',
  customerController.createCustomer.bind(customerController)
);
router.post(
  '/customers/updateCustomer',
  customerController.updateCustomer.bind(customerController)
);
router.post(
  '/customers/deleteCustomer',
  customerController.deleteCustomer.bind(customerController)
);
router.post(
  '/customers/updateApprovalStatus',
  customerController.updateApprovalStatus.bind(customerController)
);
router.post(
  '/customers/updateBulkApprovalStatus',
  customerController.updateBulkApprovalStatus.bind(customerController)
);

export default router;
