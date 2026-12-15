import { NextFunction, Response } from 'express';
import { AuthRequest } from '../../../shared/types/auth.types';
import { createConfiguredError } from '../../../shared/utils/error.util';
import hostSettingsService, { HostSettingsService } from '../services/host-settings.service';

export class HostSettingsController {
  constructor(private readonly service: HostSettingsService = hostSettingsService) {}

  async update(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const hostId = Number(req.user?.hostId);
      if (!Number.isSafeInteger(hostId) || hostId <= 0) {
        throw createConfiguredError('AUTH_REQUIRED', 'Authentication required', 401);
      }
      const data = await this.service.update(hostId, req.body);
      res.status(200).json({ success: true, message: 'Host settings updated successfully', data });
    } catch (error) {
      next(error);
    }
  }
}

export default new HostSettingsController();
