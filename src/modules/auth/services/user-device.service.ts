import userRepository from '../repositories/user.repository';

class UserDeviceService {
  async findActiveDevicesByUsers(hostId: number, userIds: number[]) {
    return userRepository.findActiveDevicesByUsers(hostId, userIds);
  }
}

export default new UserDeviceService();
