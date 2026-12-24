import userRepository from '../repositories/user.repository';
import { UserAccessScope } from '../../../shared/utils/user-access-scope.util';

class UserDirectoryService {
  async getFieldUsers(
    hostId: number,
    userAccess: UserAccessScope,
    excludedUserIds: number[] = [],
    reportingManagerId?: number | null
  ): Promise<Array<{ userId: number; name: string }>> {
    return userRepository.getFieldUsers(hostId, userAccess, excludedUserIds, reportingManagerId);
  }
}

export default new UserDirectoryService();
