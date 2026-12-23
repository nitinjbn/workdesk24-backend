import userRepository from '../repositories/user.repository';
import { UserAccessScope } from '../../../shared/utils/user-access-scope.util';

class UserDirectoryService {
  async getFieldUsers(
    hostId: number,
    userAccess: UserAccessScope
  ): Promise<Array<{ userId: number; name: string }>> {
    return userRepository.getFieldUsers(hostId, userAccess);
  }
}

export default new UserDirectoryService();
