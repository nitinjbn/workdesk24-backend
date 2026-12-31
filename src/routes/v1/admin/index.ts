import { Router } from 'express';
import rateLimitConfig from '../../../config/rateLimit';
import {
  authMiddleware,
  requireAdminRole,
  switchUserAuthentication,
} from '../../../shared/middleware/auth.middleware';
import {
  requireAdminCsrfToken,
  requireAdminSwitchCsrfToken,
} from '../../../shared/middleware/csrf.middleware';
import adminAuthController from '../../../modules/admin/controllers/auth.controller';
import userRoutes from './users.routes';
import productRoutes from './products.routes';
import customerRoutes from './customers.routes';
import reportRoutes from './reports.routes';
import inquiryRoutes from './inquiries.routes';
import dashboardRoutes from './dashboard.routes';
import aiRoutes from './ai.routes';
import aiInsightsRoutes from './ai-insights.routes';
import leavesRoutes from './leaves.routes';
import geoFencingRoutes from './geo-fencing.routes';
import taskRoutes from './tasks.routes';
import teamRoutes from './teams.routes';
import visitRoutes from './visits.routes';
import beatPlanRoutes from './beat-plans.routes';
import areasRoutes from './areas.routes';
import hostSettingsRoutes from './host-settings.routes';
import targetRoutes from './targets.routes';
import whatsappRoutes from './whatsapp.routes';
import scheduledReportCatalogRoutes from './scheduled-report-catalog.routes';
import { apiLogRouteContext } from '../../../modules/api-logs';
import { requireSupportReadOnlyPolicy } from '../../../shared/middleware/support-access.middleware';
import { loadAdminAccessContext } from '../../../shared/middleware/admin-access-context.middleware';

const router = Router();

router.post(
  '/switchUser',
  apiLogRouteContext('admin', 'auth'),
  rateLimitConfig.auth,
  switchUserAuthentication,
  requireAdminSwitchCsrfToken,
  adminAuthController.switchUser.bind(adminAuthController)
);

router.post(
  '/validateSubDomain',
  apiLogRouteContext('admin', 'auth'),
  rateLimitConfig.auth,
  adminAuthController.validateSubDomain.bind(adminAuthController)
);
router.post(
  '/login',
  apiLogRouteContext('admin', 'auth'),
  rateLimitConfig.auth,
  adminAuthController.login.bind(adminAuthController)
);
router.post(
  '/refresh',
  apiLogRouteContext('admin', 'auth'),
  rateLimitConfig.auth,
  requireAdminCsrfToken,
  adminAuthController.refresh.bind(adminAuthController)
);
router.post(
  '/logout',
  apiLogRouteContext('admin', 'auth'),
  requireAdminCsrfToken,
  adminAuthController.logout.bind(adminAuthController)
);

router.use(authMiddleware);
router.use(requireAdminRole);
router.use(requireAdminCsrfToken);
router.use(requireSupportReadOnlyPolicy);
router.use(loadAdminAccessContext);
// IMPORTANT: req.user contains the authenticated admin user's information

router.post(
  '/changePassword',
  apiLogRouteContext('admin', 'auth'),
  adminAuthController.changePassword.bind(adminAuthController)
);

router.use(apiLogRouteContext('admin', 'users'), userRoutes);
router.use(apiLogRouteContext('admin', 'products'), productRoutes);
router.use(apiLogRouteContext('admin', 'customers'), customerRoutes);
router.use(apiLogRouteContext('admin', 'reports'), reportRoutes);
router.use(apiLogRouteContext('admin', 'inquiries'), inquiryRoutes);
router.use(apiLogRouteContext('admin', 'dashboard'), dashboardRoutes);
router.use(apiLogRouteContext('admin', 'ai'), aiRoutes);
router.use(apiLogRouteContext('admin', 'ai-insights'), aiInsightsRoutes);
router.use(apiLogRouteContext('admin', 'leaves'), leavesRoutes);
router.use(apiLogRouteContext('admin', 'geo-fencing'), geoFencingRoutes);
router.use('/tasks', apiLogRouteContext('admin', 'tasks'), taskRoutes);
router.use('/teams', apiLogRouteContext('admin', 'teams'), teamRoutes);
router.use('/visits', apiLogRouteContext('admin', 'visits'), visitRoutes);
router.use('/beat-plans', apiLogRouteContext('admin', 'visits'), beatPlanRoutes);
router.use('/areas', apiLogRouteContext('admin', 'areas'), areasRoutes);
router.use('/host-settings', apiLogRouteContext('admin', 'host-settings'), hostSettingsRoutes);
router.use('/targets', apiLogRouteContext('admin', 'targets'), targetRoutes);
router.use('/whatsapp', apiLogRouteContext('admin', 'whatsapp'), whatsappRoutes);
router.use(apiLogRouteContext('admin', 'reports'), scheduledReportCatalogRoutes);

export default router;
