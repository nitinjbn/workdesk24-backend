import { NextFunction, Response } from 'express';
import { AuthRequest } from '../../../shared/types/auth.types';
import { createConfiguredError } from '../../../shared/utils/error.util';
import beatPlanService, { BeatActor, BeatPlanService } from '../services/beat-plan.service';

type Action = 'create' | 'list' | 'detail' | 'update' | 'pause' | 'resume' | 'cancel' |
  'scheduleAdd' | 'scheduleUpdate' | 'scheduleEnabled' | 'scheduleDelete' |
  'customersAdd' | 'customersRemove' | 'customersList' | 'areasAdd' | 'areasRemove' | 'areasList' |
  'applicableCustomers';

export class BeatPlanController {
  constructor(private readonly scope: 'admin' | 'app', private readonly service: BeatPlanService = beatPlanService) {}

  handle(action: Action) {
    return async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
      try {
        const hostId = Number(req.user?.hostId);
        const id = Number(req.user?.id);
        if (!Number.isSafeInteger(hostId) || hostId <= 0 || !Number.isSafeInteger(id) || id <= 0) {
          throw createConfiguredError('AUTH_REQUIRED', 'Authentication required', 401);
        }
        const actor: BeatActor = { hostId, id, scope: this.scope,
          isAdmin: Number(req.user?.isAdminUser) === 1 ||
            (req.authContext?.isSupportSession === true && Number(req.user?.isSuperAdmin) === 1) };
        const body = req.body ?? {};
        if (typeof body !== 'object' || Array.isArray(body)) {
          throw createConfiguredError('BEAT_PLAN_ERROR', 'Request body must be an object', 400);
        }
        const data = await this.service[action](actor, body);
        res.status(action === 'create' || action === 'scheduleAdd' ? 201 : 200)
          .json({ success: true, message: 'Beat Plan request completed successfully', data });
      } catch (error) {
        next(error);
      }
    };
  }
}
