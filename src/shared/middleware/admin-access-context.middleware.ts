import { NextFunction, Response } from 'express';
import authService from '../../modules/auth/services/auth.service';
import { AuthRequest } from '../types/auth.types';
import { createConfiguredError } from '../utils/error.util';

export const loadAdminAccessContext = async (
  req: AuthRequest,
  _res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.user) {
      next(createConfiguredError('AUTH_REQUIRED', 'Authentication required', 401, 'AUTH_REQUIRED'));
      return;
    }

    const isTeamLeader = Number(req.user.isTeamLeader) === 1;
    const allowedUsers = isTeamLeader
      ? await authService.getReportHierarchyIds(req.user.hostId, req.user.id)
      : [];
    req.context = {
      ...req.context,
      allowedUsers,
      isTeamLeader,
      isAdminUser: Number(req.user.isAdminUser) === 1,
    };
    console.log('Admin access context loaded:', req.context);
    next();
  } catch (error) {
    next(error);
  }
};
