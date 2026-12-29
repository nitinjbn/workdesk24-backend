import userRepository from '../../auth/repositories/user.repository';
import { PaginationParams } from '../../../shared/types/base.types';
import userDirectoryService from '../../auth/services/user-directory.service';
import { UserAccessScope } from '../../../shared/utils/user-access-scope.util';
import { createConfiguredError } from '../../../shared/utils/error.util';
import authService from '../../auth/services/auth.service';
import userNotificationService from '../../notifications/master/userNotificationService';

export class UserService {
  async forceLogoutAppUser(hostId: number, userId: number) {
    const revokedSessions = await authService.forceLogoutAppUser(hostId, userId);
    const push = await userNotificationService.sendForceLogout(hostId, userId);
    return { userId, revokedSessions, push };
  }

  async getUserFilterOptions(hostId: number, userAccess: UserAccessScope, filter: unknown = {}) {
    if (!filter || typeof filter !== 'object' || Array.isArray(filter)) {
      throw createConfiguredError('VALIDATION_ERROR', 'filter must be an object');
    }
    const excludeUserId = 'excludeUserId' in filter ? filter.excludeUserId : undefined;
    const excludeOtherTeamMembers = 'excludeOtherTeamMembers' in filter ? filter.excludeOtherTeamMembers : undefined;
    const excludeOtherTeamLeaders = 'excludeOtherTeamLeaders' in filter ? filter.excludeOtherTeamLeaders : undefined;
    const teamLeaderId = 'teamLeaderId' in filter ? filter.teamLeaderId : undefined;
    const ids: unknown[] = excludeUserId === undefined
      ? []
      : Array.isArray(excludeUserId) ? excludeUserId : [excludeUserId];
    if (!ids.every((id): id is number => typeof id === 'number' && Number.isSafeInteger(id) && id > 0)) {
      throw createConfiguredError(
        'VALIDATION_ERROR', 'excludeUserId must be a positive integer or an array of positive integers'
      );
    }
    if (excludeOtherTeamMembers !== undefined && typeof excludeOtherTeamMembers !== 'boolean') {
      throw createConfiguredError('VALIDATION_ERROR', 'excludeOtherTeamMembers must be a boolean');
    }
    if (excludeOtherTeamLeaders !== undefined && typeof excludeOtherTeamLeaders !== 'boolean') {
      throw createConfiguredError('VALIDATION_ERROR', 'excludeOtherTeamLeaders must be a boolean');
    }
    let selectedTeamLeaderId: number | undefined;
    if ((excludeOtherTeamMembers || excludeOtherTeamLeaders) && teamLeaderId != null) {
      if (typeof teamLeaderId !== 'number' || !Number.isSafeInteger(teamLeaderId) || teamLeaderId <= 0) {
        throw createConfiguredError('VALIDATION_ERROR', 'teamLeaderId must be a positive integer');
      }
      selectedTeamLeaderId = teamLeaderId;
    }
    let reportingManagerId: number | null | undefined;
    if (excludeOtherTeamMembers) {
      reportingManagerId = selectedTeamLeaderId ?? null;
    }
    return {
      users: await userDirectoryService.getFieldUsers(
        hostId, userAccess, [...new Set(ids)], reportingManagerId,
        excludeOtherTeamLeaders ? { exceptUserId: selectedTeamLeaderId } : undefined
      ),
    };
  }

  async getAllUsers(params: PaginationParams) {
    return userRepository.paginate(params);
  }

  async getUserById(id: number) {
    const user = await userRepository.findById(id);
    if (!user) {
      throw new Error('User not found');
    }
    return user;
  }

  async updateUser(id: number, data: { email?: string; name?: string }) {
    const user = await userRepository.update(id, data as any);
    if (!user) {
      throw new Error('User not found');
    }
    return user;
  }

  async deleteUser(id: number, requestUserId: number) {
    if (id === requestUserId) {
      throw new Error('Cannot delete your own account');
    }

    const success = await userRepository.delete(id);
    if (!success) {
      throw new Error('User not found');
    }

    return { success: true };
  }
}

export default new UserService();
