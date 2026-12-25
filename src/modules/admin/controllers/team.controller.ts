import { NextFunction, Response } from 'express';
import { AuthRequest } from '../../../shared/types/auth.types';
import { createConfiguredError } from '../../../shared/utils/error.util';
import { resolveUserAccessScope } from '../../../shared/utils/user-access-scope.util';
import teamService from '../../auth/services/team.service';

export class TeamController {
  private async respond(
    req: AuthRequest, res: Response, next: NextFunction,
    action: 'create' | 'list' | 'getAllTeams' | 'hierarchy' | 'detail' | 'update' | 'remove' | 'listMembers' | 'addMember' | 'updateMember' | 'removeMember',
    message: string
  ): Promise<void> {
    try {
      const body = req.body === undefined ? {} : req.body;
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw createConfiguredError('VALIDATION_ERROR', 'Request body must be an object', 400, 'VALIDATION_ERROR');
      }
      const payload = {
        hostId: Number(req.user?.hostId),
        createdByUserId: Number(req.user?.id),
        isAdmin: Number(req.user?.isAdminUser) === 1 ||
          req.context?.isTeamLeader === true ||
          (req.authContext?.isSupportSession === true && Number(req.user?.isSuperAdmin) === 1),
        teamName: body.teamName,
        teamLeaderId: body.teamLeaderId,
        isEnabled: body.isEnabled,
        teamId: body.teamId,
        userId: body.userId,
        members: body.members,
        filters: body.filters,
        search: body.search,
        page: body.page,
        limit: body.limit,
      };
      let data;
      if (action === 'getAllTeams' || action === 'hierarchy') {
        const userAccess = resolveUserAccessScope(req.context);
        const isSupportAdmin = req.authContext?.isSupportSession === true &&
          Number(req.user?.isSuperAdmin) === 1;
        const userId = Number(req.user?.id);
        if (userAccess.allowedUserIds !== null && !isSupportAdmin &&
          (!Number.isSafeInteger(userId) || userId <= 0)) {
          throw createConfiguredError('AUTH_REQUIRED', 'Valid authenticated user is required', 401, 'AUTH_REQUIRED');
        }
        const allowedUserIds = userAccess.allowedUserIds === null || isSupportAdmin
          ? null
          : action === 'hierarchy'
            ? [...new Set([userId, ...userAccess.allowedUserIds])]
            : [userId];
        data = action === 'hierarchy'
          ? await teamService.hierarchy({ ...payload, userAccess: { allowedUserIds } })
          : await teamService.getAllTeams({ ...payload, userAccess: { allowedUserIds } });
      } else {
        data = await teamService[action](payload);
      }
      res.json({ success: true, message, data });
    } catch (error) {
      next(error);
    }
  }

  create = (req: AuthRequest, res: Response, next: NextFunction) =>
    this.respond(req, res, next, 'create', 'Team created successfully');
  list = (req: AuthRequest, res: Response, next: NextFunction) =>
    this.respond(req, res, next, 'list', 'Teams retrieved successfully');
  getAllTeams = (req: AuthRequest, res: Response, next: NextFunction) =>
    this.respond(req, res, next, 'getAllTeams', 'Teams retrieved successfully');
  hierarchy = (req: AuthRequest, res: Response, next: NextFunction) =>
    this.respond(req, res, next, 'hierarchy', 'Team hierarchy retrieved successfully');
  detail = (req: AuthRequest, res: Response, next: NextFunction) =>
    this.respond(req, res, next, 'detail', 'Team retrieved successfully');
  update = (req: AuthRequest, res: Response, next: NextFunction) =>
    this.respond(req, res, next, 'update', 'Team updated successfully');
  remove = (req: AuthRequest, res: Response, next: NextFunction) =>
    this.respond(req, res, next, 'remove', 'Team deleted successfully');
  listMembers = (req: AuthRequest, res: Response, next: NextFunction) =>
    this.respond(req, res, next, 'listMembers', 'Team members retrieved successfully');
  addMember = (req: AuthRequest, res: Response, next: NextFunction) =>
    this.respond(req, res, next, 'addMember', 'Team member added successfully');
  updateMember = (req: AuthRequest, res: Response, next: NextFunction) =>
    this.respond(req, res, next, 'updateMember', 'Team member updated successfully');
  removeMember = (req: AuthRequest, res: Response, next: NextFunction) =>
    this.respond(req, res, next, 'removeMember', 'Team member removed successfully');
}

export default new TeamController();
