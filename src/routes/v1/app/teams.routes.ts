import { Router } from 'express';
import eligibilityController from '../../../modules/auth/controllers/assignment-eligibility.controller';
import syncController from '../../../modules/sync/controllers/sync.controller';

const router = Router();

// TODO: Below routes is commented because TEAM_MANGEMENT_FEATURE is not implemented yet in Admin Portal
//router.post('/getEligibleUsers', eligibilityController.getEligibleUsers.bind(eligibilityController));

// TODO: Below routes is parked temporarily for assignment purposes untill Team Management is implemented
router.post('/getEligibleUsers', syncController.getUsers.bind(syncController));

export default router;
