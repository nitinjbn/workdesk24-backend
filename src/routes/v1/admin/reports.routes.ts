import { Router } from 'express';
import reportController from '../../../modules/reporting/controllers/report.controller';
import targetController from '../../../modules/targets/controllers/target.controller';
import orderShareController from '../../../modules/sync/controllers/order-share.controller';

const router = Router();

router.post('/reports/getGPSHistory', reportController.getAdminGpsHistory.bind(reportController));
router.post(
  '/reports/getGPSHistory/journey',
  reportController.getAdminGpsHistoryJourney.bind(reportController)
);

router.post('/reports/getAttendance', reportController.getAdminAttendance.bind(reportController));
router.post('/reports/getVisits', reportController.getVisits.bind(reportController));
router.post('/reports/getOrders', reportController.getOrders.bind(reportController));
router.post('/reports/orders/share', orderShareController.shareAdmin.bind(orderShareController));
router.post('/reports/getPayments', reportController.getPayments.bind(reportController));
router.post('/reports/getFeedbacks', reportController.getFeedbacks.bind(reportController));
router.post('/reports/getImages', reportController.getImages.bind(reportController));

router.post('/reports/getAllActivities', reportController.getAllActivities.bind(reportController));
router.post('/reports/getLastLocations', reportController.getLastLocations.bind(reportController));
router.post('/reports/getActivityTrend', reportController.getActivityTrend.bind(reportController));

router.post(
  '/reports/getMonthlyAttendance',
  reportController.getMonthlyAttendance.bind(reportController)
);
router.post(
  '/reports/getEmployeePerformance',
  reportController.getEmployeePerformance.bind(reportController)
);

router.post('/reports/dailyTargets', targetController.dailyReport.bind(targetController));
router.post('/reports/dailyTargetsHistory', targetController.dailyHistory.bind(targetController));
router.post('/reports/monthlyTargets', targetController.monthlyReport.bind(targetController));
router.post(
  '/reports/monthlyTargetsHistory',
  targetController.monthlyHistory.bind(targetController)
);

export default router;
