import userRepository from '../repositories/user.repository';

class UserDirectoryService {
  async getFieldUsers(hostId: number): Promise<Array<{ userId: number; name: string }>> {
    return userRepository.getFieldUsers(hostId);
  }
}

export default new UserDirectoryService();
