import { BaseRepository } from '../../../shared/repositories/base.repository';
import User from '../../../models/schemas/User';
import UserDevice from '../../../models/schemas/UserDevices';
import { Op, Transaction, WhereOptions } from 'sequelize';
import { UserOTP, UserAttendanceSite, AttendanceSite, Team } from '../../../models';
import { DateTimeFormatUtil } from '../../../shared/utils/date-time-format.util';
import UserOTPDeliveries from '../../../models/schemas/UserOTPDeliveries';
import { applyUserAccessScope, UserAccessScope } from '../../../shared/utils/user-access-scope.util';

export class UserRepository extends BaseRepository<typeof User.prototype> {
  constructor() {
    super(User as any);
  }

  async findDirectReportIds(
    hostId: number,
    reportingManagerId: number | number[]
  ): Promise<number[]> {
    const users = await User.findAll({
      attributes: ['id'],
      where: {
        hostId,
        reportingManagerId: Array.isArray(reportingManagerId)
          ? { [Op.in]: reportingManagerId }
          : reportingManagerId,
        isDeleted: 0,
      },
    });

    return users.map((user) => {
      const id = Number(user.id);
      if (!Number.isSafeInteger(id) || id <= 0) {
        throw new Error('Direct report has an invalid user ID');
      }
      return id;
    });
  }

  async getFieldUsers(
    hostId: number,
    userAccess: UserAccessScope,
    excludedUserIds: number[] = [],
    reportingManagerId?: number | null,
    teamLeaderFilter?: { exceptUserId?: number }
  ): Promise<Array<{ userId: number; name: string }>> {
    const excludedIds = new Set(excludedUserIds);
    if (excludedIds.size) {
      const excludedUsers = await User.findAll({
        attributes: ['reportingManagerId'],
        where: {
          hostId,
          id: { [Op.in]: [...excludedIds] },
          isDeleted: 0,
        },
        raw: true,
      });
      for (const excludedUser of excludedUsers as Array<{ reportingManagerId?: number | null }>) {
        const teamLeaderId = Number(excludedUser.reportingManagerId);
        if (Number.isSafeInteger(teamLeaderId) && teamLeaderId > 0) {
          excludedIds.add(teamLeaderId);
        }
      }
    }
    if (teamLeaderFilter) {
      const teams = await Team.findAll({
        attributes: ['teamLeaderId'],
        where: { hostId, isDeleted: 0, teamLeaderId: { [Op.ne]: null } },
        raw: true,
      });
      for (const team of teams) {
        const id = Number(team.teamLeaderId);
        if (!Number.isSafeInteger(id) || id <= 0) {
          throw new Error('Team has an invalid leader ID');
        }
        if (id !== teamLeaderFilter.exceptUserId) excludedIds.add(id);
      }
    }
    const includeSelectedLeader = teamLeaderFilter?.exceptUserId !== undefined &&
      reportingManagerId === teamLeaderFilter.exceptUserId;
    const where = {
      hostId, isDeleted: 0, isFieldAppUser: 1,
      ...(excludedIds.size ? { id: { [Op.notIn]: [...excludedIds] } } : {}),
      ...(includeSelectedLeader
        ? { [Op.or]: [{ reportingManagerId }, { id: teamLeaderFilter.exceptUserId }] }
        : reportingManagerId !== undefined ? { reportingManagerId } : {}),
    };
    const users = await User.findAll({
      attributes: ['id', 'name'],
      where: applyUserAccessScope(where, userAccess, 'id'),
      order: [
        ['name', 'ASC'],
        ['id', 'ASC'],
      ],
    });

    return users.map((user) => ({ userId: user.id, name: user.name }));
  }

  async create(data: Partial<typeof User.prototype>): Promise<typeof User.prototype> {
    // Set default values (password hashing handled by model hook)
    const now = Math.floor(Date.now() / 1000);
    return this.model.create({
      ...data,
      role: (data as any).role || 'user',
      accountStatus:
        (data as any).accountStatus !== undefined ? (data as any).accountStatus : 'ACTIVE',
      lastLoginAt: (data as any).lastLoginAt || null,
      createdAt: now,
      updatedAt: now,
      isDeleted: 0,
      deletedAt: null,
    } as any);
  }

  async findByEmail(email: string): Promise<typeof User.prototype | null> {
    return this.findOne({ email } as WhereOptions<typeof User.prototype>);
  }

  async existsByEmail(email: string): Promise<boolean> {
    const count = await this.count({ email } as WhereOptions<typeof User.prototype>);
    return count > 0;
  }

  async findWithPassword(email: string): Promise<typeof User.prototype | null> {
    return this.model.findOne({
      where: { email, isDeleted: 0 } as WhereOptions<typeof User.prototype>,
      attributes: { include: ['password'] },
    });
  }

  async findByIdWithPassword(
    id: number,
    transaction?: Transaction,
    lock = false
  ): Promise<typeof User.prototype | null> {
    return this.model.findOne({
      where: { id, isDeleted: 0 } as WhereOptions<typeof User.prototype>,
      attributes: { include: ['password'] },
      transaction,
      lock: transaction && lock ? transaction.LOCK.UPDATE : undefined,
    });
  }

  async findWithHostIdAndEmail(
    email: string,
    hostId: number
  ): Promise<typeof User.prototype | null> {
    const where: WhereOptions<typeof User.prototype> = { hostId, email, isDeleted: 0 };
    return this.model.findOne({
      where: where,
      attributes: { include: ['password'] },
    });
  }

  async getAttendanceSitesForUser(
    userId: number
  ): Promise<
    Array<{ locationName: string; latitude: number; longitude: number; radiusMeters: number }>
  > {
    const assignments = await UserAttendanceSite.findAll({
      where: { userId, isDeleted: 0, isEnabled: 1 },
      include: [
        {
          model: AttendanceSite,
          as: 'attendanceSite',
          where: { isDeleted: 0, isEnabled: 1 },
          attributes: ['siteName', 'latitude', 'longitude', 'radiusMeters'],
          required: true,
        },
      ],
      raw: true,
      nest: true,
    });

    return assignments.map((assignment: any) => ({
      locationName: assignment.attendanceSite.siteName,
      latitude: assignment.attendanceSite.latitude,
      longitude: assignment.attendanceSite.longitude,
      radiusMeters: assignment.attendanceSite.radiusMeters,
    }));
  }

  async getUsersByFilter(filter: any): Promise<any> {
    if (!filter) {
      throw new Error('Filter is required');
    }
    const { deviceId, ...where } = filter;
    // const where:any = {deviceId, ...filter}; // Remove this line as it's redundant

    // Ensure that isDeleted is always checked to be 0 unless explicitly provided in the filter
    if (!Object.prototype.hasOwnProperty.call(where, 'isDeleted')) {
      where.isDeleted = 0;
    }
    const users = await User.findAll({
      where,
      //raw: true,
      logging: console.log, // Enable logging for debugging
      include: [
        {
          model: UserDevice,
          as: 'device',
          where: { deviceId: filter.deviceId }, // Filter by deviceId if provided
          required: false, // Left join to include users even if they have no devices
        },
      ],
    });
    return users?.map((user) => user.get({ plain: true })) || [];
  }

  async saveOtpForUser(payload: {
    hostId: number;
    userId: number;
    identifierType: string;
    identifierValue: string;
    otpCode: string;
    expiresAt: number;
    purpose: string;
    messageId?: string;
    maxAttempts: number;
    requestIp: string;
    createdAt: number;
    otpDeliveries: Array<{
      deliveryChannel: string;
      destination: string;
      messageId?: string;
      provider?: string;
      status?: string | null;
      failedReason?: string | null;
      sentAt?: number | null;
    }>;
  }): Promise<any> {
    const {
      hostId,
      userId,
      identifierType,
      identifierValue,
      otpCode,
      expiresAt,
      purpose,
      maxAttempts,
      requestIp,
      createdAt,
      otpDeliveries,
    } = payload;
    const createdOtpResult = await UserOTP.create({
      hostId,
      userId,
      identifierType,
      identifierValue,
      otpHash: otpCode, // Store the OTP code directly; hashing can be done in the model hook if needed
      expiresAt,
      purpose,
      maxAttempts,
      requestIp,
      createdAt,
    });

    // Save OTP deliveries if provided
    if (otpDeliveries && otpDeliveries.length > 0) {
      const otpDeliveryRecords = otpDeliveries.map((delivery) => ({
        hostId,
        userId,
        otpId: createdOtpResult.id,
        deliveryChannel: delivery.deliveryChannel,
        destination: delivery.destination,
        providerMessageId: delivery.messageId || null,
        provider: delivery.provider || null,
        status: delivery.status || 'PENDING',
        failureReason: delivery.failedReason || null,
        sentAt: delivery.sentAt || null,
        createdAt,
      }));
      await UserOTPDeliveries.bulkCreate(otpDeliveryRecords);
    }

    return createdOtpResult;
  }

  async findLatestOtpByIdentifier(payload: {
    hostId: number;
    userId: number;
    purpose: string;
  }): Promise<typeof UserOTP.prototype | null> {
    const { hostId, userId, purpose } = payload;

    return UserOTP.findOne({
      where: {
        hostId,
        userId,
        purpose,
      },
      order: [
        ['createdAt', 'DESC'],
        ['id', 'DESC'],
      ],
    });
  }

  async incrementOtpAttempt(otpId: number): Promise<void> {
    await UserOTP.increment('attemptCount', {
      by: 1,
      where: { id: otpId },
    });
  }

  async updateOtpStatus(payload: {
    otpId: number;
    status: string;
    verifiedAt?: number | null;
  }): Promise<void> {
    const { otpId, status, verifiedAt } = payload;

    await UserOTP.update(
      {
        status,
        ...(verifiedAt !== undefined ? { verifiedAt } : {}),
      },
      {
        where: { id: otpId },
        individualHooks: true,
      }
    );
  }

  async isDeviceRegistered(payload: {
    hostId: number;
    userId: number;
    deviceId: string;
  }): Promise<boolean> {
    const { hostId, userId, deviceId } = payload;

    const device = await UserDevice.findOne({
      where: {
        hostId,
        userId,
        deviceId,
      },
    });

    return !!device;
  }

  async unregisterUserOtherDevices(payload: {
    hostId: number;
    userId: number;
    excludeDeviceId: string;
  }): Promise<void> {
    const { hostId, userId, excludeDeviceId } = payload;

    await UserDevice.update(
      { isActive: 0 },
      {
        where: {
          hostId,
          userId,
          deviceId: { [Op.ne]: excludeDeviceId },
        },
      }
    );
  }

  async updateUserDeviceDetails(payload: {
    hostId: number;
    userId: number;
    deviceId: string;
    deviceName?: string;
    deviceModel?: string;
    manufacturer?: string;
    brand?: string;
    device?: string;
    product?: string;
    hardware?: string | null;
    osVersion?: string;
    sdkInt?: number;
    appVersion?: string | null;
    storageTotalBytes?: number | null;
    storageAvailableBytes?: number | null;
    storageUsedBytes?: number | null;
    fcmToken?: string | null;
    isActive?: number;
    sessionId?: string;
    createdAt?: number;
  }, transaction?: Transaction): Promise<UserDevice> {
    const { hostId, userId, deviceId, ...deviceData } = payload;

    // Try to find existing device record
    const existingDevice = await UserDevice.findOne({
      where: {
        hostId,
        userId,
        deviceId,
      },
      transaction,
    });

    if (existingDevice) {
      // Update existing record
      await existingDevice.update(deviceData, { transaction });
      return existingDevice;
    } else {
      // Create new record
      return await UserDevice.create({
        hostId,
        userId,
        deviceId,
        ...deviceData,
        createdAt: deviceData.createdAt || DateTimeFormatUtil.getCurrentUnixTime(),
      }, { transaction });
    }
  }

  async findActiveDevicesByUser(hostId: number, userId: number): Promise<UserDevice[]> {
    return UserDevice.findAll({
      where: {
        hostId,
        userId,
        isActive: 1,
        fcmToken: { [Op.ne]: null },
      },
      order: [['id', 'ASC']],
      logging: console.log,
    });
  }

  async findActiveDevicesByUsers(hostId: number, userIds: number[]): Promise<UserDevice[]> {
    return UserDevice.findAll({
      attributes: ['userId', 'deviceId', 'fcmToken'],
      where: {
        hostId,
        userId: { [Op.in]: userIds },
        isActive: 1,
        fcmToken: { [Op.ne]: null },
      },
      include: [{
        model: User,
        as: 'user',
        attributes: [],
        where: { hostId, isDeleted: 0 },
        required: true,
      }],
      logging: false,
    });
  }

  async getLatestDeviceIdByUser(hostId: number, userId: number): Promise<string | null> {
    const device = await UserDevice.findOne({
      where: {
        hostId,
        userId,
      },
      order: [
        ['updatedAt', 'DESC'],
        ['createdAt', 'DESC'],
        ['id', 'DESC'],
      ],
    });

    const deviceId = device?.deviceId?.trim();
    return deviceId || null;
  }
}

export default new UserRepository();
