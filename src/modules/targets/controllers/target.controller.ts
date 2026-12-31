import { NextFunction, Response } from 'express';
import type { AuthRequest } from '../../../shared/types/auth.types';
import { createConfiguredError } from '../../../shared/utils/error.util';
import { resolveUserAccessScope } from '../../../shared/utils/user-access-scope.util';
import targetService from '../services/target.service';

export class TargetController {
  async appDailyHistory(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const data = await targetService.appDailyHistory(
        { hostId: Number(req.user?.hostId), id: Number(req.user?.id) },
        req.body ?? {}
      );
      res.json({ success: true, message: 'Daily target history retrieved successfully', data });
    } catch (error) {
      next(error);
    }
  }

  async appMonthlyHistory(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const data = await targetService.appMonthlyHistory(
        { hostId: Number(req.user?.hostId), id: Number(req.user?.id) },
        req.body ?? {}
      );
      res.json({ success: true, message: 'Monthly target history retrieved successfully', data });
    } catch (error) {
      next(error);
    }
  }

  async update(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      // if (process.env.TARGET_UPDATE_ENABLED !== 'true') {
      //   throw createConfiguredError('TARGET_UPDATE_DISABLED', 'Target updates are not enabled', 503, 'TARGET_UPDATE_DISABLED');
      // }
      const data = await targetService.update(
        {
          hostId: Number(req.user?.hostId),
          id: Number(req.user?.id),
        },
        req.body ?? {}
      );
      res.json({ success: true, message: 'Target updated successfully', data });
    } catch (error) {
      next(error);
    }
  }

  async dailyReport(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const data = await targetService.dailyReport(
        {
          hostId: Number(req.user?.hostId),
          id: Number(req.user?.id),
        },
        req.body ?? {},
        resolveUserAccessScope(req.context)
      );
      res.json({ success: true, message: 'Daily target report retrieved successfully', data });
    } catch (error) {
      next(error);
    }
  }

  async dailyHistory(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const data = await targetService.dailyHistory(
        {
          hostId: Number(req.user?.hostId),
          id: Number(req.user?.id),
        },
        req.body ?? {},
        resolveUserAccessScope(req.context)
      );
      res.json({ success: true, message: 'Daily target history retrieved successfully', data });
    } catch (error) {
      next(error);
    }
  }

  async monthlyReport(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const data = await targetService.monthlyReport(
        {
          hostId: Number(req.user?.hostId),
          id: Number(req.user?.id),
        },
        req.body ?? {},
        resolveUserAccessScope(req.context)
      );
      res.json({ success: true, message: 'Monthly target report retrieved successfully', data });
    } catch (error) {
      next(error);
    }
  }

  async monthlyHistory(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const data = await targetService.monthlyHistory(
        {
          hostId: Number(req.user?.hostId),
          id: Number(req.user?.id),
        },
        req.body ?? {},
        resolveUserAccessScope(req.context)
      );
      res.json({ success: true, message: 'Monthly target history retrieved successfully', data });
    } catch (error) {
      next(error);
    }
  }

  async delete(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const data = await targetService.delete(
        {
          hostId: Number(req.user?.hostId),
          id: Number(req.user?.id),
        },
        req.body ?? {}
      );
      res.json({ success: true, message: 'Target deleted successfully', data });
    } catch (error) {
      next(error);
    }
  }

  async detail(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const data = await targetService.detail(
        {
          hostId: Number(req.user?.hostId),
          id: Number(req.user?.id),
        },
        req.body ?? {}
      );
      res.json({ success: true, message: 'Target retrieved successfully', data });
    } catch (error) {
      next(error);
    }
  }

  async list(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const data = await targetService.list(
        {
          hostId: Number(req.user?.hostId),
          id: Number(req.user?.id),
        },
        req.body ?? {},
        resolveUserAccessScope(req.context)
      );
      res.json({ success: true, message: 'Targets retrieved successfully', data });
    } catch (error) {
      next(error);
    }
  }

  async create(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const data = await targetService.create(
        {
          hostId: Number(req.user?.hostId),
          id: Number(req.user?.id),
        },
        req.body
      );
      res.status(201).json({ success: true, message: 'Target created successfully', data });
    } catch (error) {
      next(error);
    }
  }
}

export default new TargetController();
