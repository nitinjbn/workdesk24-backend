import { NextFunction, Response } from 'express';
import { AuthRequest } from '../../../shared/types/auth.types';
import { createConfiguredError } from '../../../shared/utils/error.util';
import areaService, { AreaService } from '../services/area.service';
import type { AreaActor } from '../types/area.types';

type Action = 'create' | 'update' | 'list' | 'getAllAreas' | 'appList' | 'details' | 'changeStatus' | 'delete';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export class AreaController {
  constructor(private readonly service: AreaService = areaService) {}

  handle(action: Action) {
    return async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
      try {
        const hostId = Number(req.user?.hostId);
        const id = Number(req.user?.id);
        if (!Number.isSafeInteger(hostId) || hostId <= 0 || !Number.isSafeInteger(id) || id <= 0) {
          throw createConfiguredError('AUTH_REQUIRED', 'Authentication required', 401);
        }
        const actor: AreaActor = {
          hostId,
          id,
          isAdmin:
            Number(req.user?.isAdminUser) === 1 ||
            req.context?.isTeamLeader === true ||
            (req.authContext?.isSupportSession === true && Number(req.user?.isSuperAdmin) === 1),
        };
        if (!isRecord(req.body)) {
          throw createConfiguredError('AREA_ERROR', 'Request body must be an object', 400, 'VALIDATION_ERROR');
        }

        const data = await this.service[action](actor, req.body);
        res
          .status(action === 'create' ? 201 : 200)
          .json({ success: true, message: 'Area request completed successfully', data });
      } catch (error) {
        next(error);
      }
    };
  }
}

export default new AreaController();
