import { Response, NextFunction } from 'express';
import userService from '../services/user.service';
import { ApiResponse } from '../../../shared/types/base.types';
import { AuthRequest } from '../../../shared/types/auth.types';
import { resolveUserAccessScope } from '../../../shared/utils/user-access-scope.util';
import { createConfiguredError } from '../../../shared/utils/error.util';
import { z } from 'zod';

export class UserController {
  async forceLogoutAppUser(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        throw createConfiguredError('AUTH_REQUIRED', 'Authentication required', 401, 'AUTH_REQUIRED');
      }
      const isAdmin = Number(req.user.isAdminUser) === 1;
      const isFullSupport = req.authContext?.isSupportSession === true &&
        req.authContext.accessMode === 'SUPPORT_FULL' && Number(req.user.isSuperAdmin) === 1;
      if (!isAdmin && !isFullSupport) {
        throw createConfiguredError('ACCESS_DENIED', 'Admin access is required', 403, 'ACCESS_DENIED');
      }
      const hostId = Number(req.user.hostId);
      if (!Number.isSafeInteger(hostId) || hostId <= 0) {
        throw createConfiguredError('AUTH_REQUIRED', 'Valid authenticated host is required', 401, 'AUTH_REQUIRED');
      }
      const parsed = z.object({
        userId: z.union([
          z.number().int().positive().safe(),
          z.string().regex(/^[1-9]\d*$/).refine((value) => Number.isSafeInteger(Number(value))),
        ]),
      }).safeParse(req.body);
      if (!parsed.success) {
        throw createConfiguredError('VALIDATION_ERROR', 'A valid userId is required');
      }
      const data = await userService.forceLogoutAppUser(hostId, Number(parsed.data.userId));
      res.json({
        success: true,
        message: 'App refresh sessions revoked',
        data,
      } as ApiResponse);
    } catch (error) {
      next(error);
    }
  }

  async getUserFilterOptions(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const authenticatedHostId: unknown = req.user?.hostId;
      const hostId = typeof authenticatedHostId === 'number' ||
        (typeof authenticatedHostId === 'string' && /^[1-9]\d*$/.test(authenticatedHostId))
        ? Number(authenticatedHostId)
        : NaN;
      if (!Number.isSafeInteger(hostId) || hostId <= 0) {
        res.status(401).json({
          success: false,
          message: 'Valid authenticated host is required',
          data: null,
        } as ApiResponse);
        return;
      }

      const result = await userService.getUserFilterOptions(
        hostId,
        resolveUserAccessScope(req.context),
        req.body?.filter
      );
      res.json({
        success: true,
        message: 'Users retrieved successfully',
        data: result,
      } as ApiResponse);
    } catch (error) {
      next(error);
    }
  }

  async getAllUsers(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { page = 1, limit = 10 } = req.body;

      const result = await userService.getAllUsers({
        page: parseInt(String(page)),
        limit: parseInt(String(limit)),
      });

      res.json({
        success: true,
        message: 'Users retrieved successfully',
        data: result,
      } as ApiResponse);
    } catch (error) {
      next(error);
    }
  }

  async getUserById(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = req.body;

      const user = await userService.getUserById(id);

      res.json({
        success: true,
        message: 'User retrieved successfully',
        data: user,
      } as ApiResponse);
    } catch (error) {
      next(error);
    }
  }

  async updateUser(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id, email, name } = req.body;

      const user = await userService.updateUser(id, { email, name });

      res.json({
        success: true,
        message: 'User updated successfully',
        data: user,
      } as ApiResponse);
    } catch (error) {
      next(error);
    }
  }

  async deleteUser(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = req.body;
      const requestUserId = req.user!.id;

      await userService.deleteUser(id, requestUserId);

      res.json({
        success: true,
        message: 'User deleted successfully',
      } as ApiResponse);
    } catch (error) {
      next(error);
    }
  }
}

export default new UserController();
