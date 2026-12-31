import { Router } from 'express';
import multer from 'multer';
import userController from '../../../modules/master/controllers/user.controller';
import adminUserController from '../../../modules/admin/controllers/user.controller';
import { supportHostScopeMiddleware } from '../../../shared/middleware/auth.middleware';

const router = Router();
const upload = multer({ storage: multer.memoryStorage() });

router.post('/users/addDesignation', userController.addDesignation.bind(userController));
router.post('/users/updateDesignation', userController.updateDesignation.bind(userController));
router.post('/users/getDesignations', userController.getDesignations.bind(userController));
router.post('/users/getRoles', userController.getRoles.bind(userController));
router.post('/users/getUsers', userController.getAppUsers.bind(userController));
router.post(
  '/users/getAllUsers',
  adminUserController.getUserFilterOptions.bind(adminUserController)
);
router.post('/users/getUserDetails', userController.getUserDetails.bind(userController));
router.post('/users/getDeviceHealth', userController.getDeviceHealth.bind(userController));
router.post('/users/forceLogout', adminUserController.forceLogoutAppUser.bind(adminUserController));

router.post(
  '/users/checkCreateAppUserEligibility',
  userController.checkCreateAppUserEligibility.bind(userController)
);
router.post(
  '/users/createUser',
  upload.single('media'),
  supportHostScopeMiddleware,
  userController.createAppUser.bind(userController)
);
router.post(
  '/users/updateUser',
  upload.single('media'),
  supportHostScopeMiddleware,
  userController.updateAppUser.bind(userController)
);
router.post('/users/deleteUser', userController.deleteAppUser.bind(userController));
router.post('/users/validateEmail', userController.validateUserEmail.bind(userController));
router.post('/users/validateMobile', userController.validateUserMobile.bind(userController));

export default router;
