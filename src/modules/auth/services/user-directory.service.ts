import userRepository from '../repositories/user.repository';
import { UserAccessScope } from '../../../shared/utils/user-access-scope.util';

class UserDirectoryService {
  async getFieldUsers(
    hostId: number,
    userAccess: UserAccessScope,
    excludedUserIds: number[] = [],
    reportingManagerId?: number | null,
    teamLeaderFilter?: { exceptUserId?: number }
  ): Promise<Array<{ userId: number; name: string }>> {
    return userRepository.getFieldUsers(hostId, userAccess, excludedUserIds, reportingManagerId, teamLeaderFilter);
  }
}

export default new UserDirectoryService();
