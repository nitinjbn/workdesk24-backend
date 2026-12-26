import { FindAndCountOptions, Includeable, Op } from 'sequelize';
import db, {
  User,
  UserSettings,
  Role,
  Designation,
  UserDevice,
  UserDeviceHealth,
  HolidayCalendar,
  UserAttendanceSite,
  AttendanceSite,
} from '../../../models';
import {
  CommonReportSortBy,
  GetUsersFilter,
  ReportResponse,
  ReportSortDirection,
  SingleRecordResponse,
} from '../types/master.types';
import baseReportHelper from '../helpers/base-report.helper';
import { buildCommonReportOrder } from './user-scoped-report.helper';
import { DateTimeFormatUtil } from '../../../shared/utils/date-time-format.util';
import { applyUserAccessScope, UserAccessScope } from '../../../shared/utils/user-access-scope.util';

type UserInstance = typeof User.prototype;

function normalizeUserAttendanceSites(userData: any): void {
  if (!Array.isArray(userData.userAttendanceSites)) {
    return;
  }

  userData.attendanceSites = userData.userAttendanceSites.map((userAttendanceSite: any) => {
    const attendanceSite = userAttendanceSite.attendanceSite;

    return {
      attendanceSiteId: userAttendanceSite.attendanceSiteId,
      latitude: attendanceSite?.latitude ?? null,
      longitude: attendanceSite?.longitude ?? null,
      radiusMeters: attendanceSite?.radiusMeters ?? null,
      siteName: attendanceSite?.siteName ?? null,
    };
  });

  delete userData.userAttendanceSites;
}

function normalizeUserDeviceHealth(userData: any): void {
  userData.deviceHealth = userData.device?.deviceHealth ?? null;
  if (userData.device) {
    delete userData.device.deviceHealth;
  }
}

function normalizeAttendanceSiteIds(value: unknown): number[] {
  if (Array.isArray(value)) {
    return value.map(Number).filter(Number.isInteger);
  }

  if (typeof value === 'string') {
    try {
      return normalizeAttendanceSiteIds(JSON.parse(value));
    } catch {
      return [];
    }
  }

  return [];
}

const ROLE_NAME_SUBQUERY = `(
  SELECT r.roleName
  FROM wd_roles AS r
  WHERE r.id = User.roleId
    AND r.isDeleted = 0
  LIMIT 1
)`;

export interface GetUsersQuery {
  hostId: number;
  page?: number;
  limit?: number;
  filter?: GetUsersFilter;
  sortBy: CommonReportSortBy;
  sortOrder: ReportSortDirection;
  userAccess: UserAccessScope;
}

export class usersRepository {
  async findActiveDeviceId(hostId: number, userId: number): Promise<string | null> {
    const device = await UserDevice.findOne({
      attributes: ['deviceId'],
      where: { hostId, userId, isActive: 1 },
      order: [['id', 'DESC']],
      logging: false,
    });
    return device?.deviceId ?? null;
  }

  async findDeviceHealth(hostId: number, userId: number, deviceId: string) {
    const health = await UserDeviceHealth.findOne({
      attributes: { exclude: ['isDeleted', 'deletedAt'] },
      where: { hostId, userId, deviceId, isDeleted: 0 },
      logging: false,
    });
    return health?.deviceId === deviceId ? health.get({ plain: true }) : null;
  }

  async searchEmployeesForAI(params: {
    hostId: number;
    search: string;
  }): Promise<Array<Pick<UserInstance, 'id' | 'name' | 'employeeCode' | 'email'>>> {
    const search = params.search.trim();

    if (!search) {
      return [];
    }

    const users = await User.findAll({
      attributes: ['id', 'name', 'employeeCode', 'email'],
      where: {
        hostId: params.hostId,
        isDeleted: 0,
        isFieldAppUser: 1,
        accountStatus: 'ACTIVE',
        [Op.or]: [
          { name: { [Op.like]: `%${search}%` } },
          { employeeCode: { [Op.like]: `%${search}%` } },
          { email: { [Op.like]: `%${search}%` } },
        ],
      },
      order: [
        ['name', 'ASC'],
        ['id', 'ASC'],
      ],
    });

    return users;
  }

  async findActiveEmployeeForAI(params: {
    hostId: number;
    userId: number;
  }): Promise<Pick<UserInstance, 'id' | 'name' | 'employeeCode'> | null> {
    const user = await User.findOne({
      attributes: ['id', 'name', 'employeeCode'],
      where: {
        id: params.userId,
        hostId: params.hostId,
        isDeleted: 0,
        accountStatus: 'ACTIVE',
      },
    });

    return user;
  }

  async getUsers(params: GetUsersQuery): Promise<ReportResponse<UserInstance>> {
    const { page, limit, filter = {}, hostId, sortBy, sortOrder } = params;
    const { offset } = baseReportHelper.normalizePagination({ page, limit });
    const order = buildCommonReportOrder(sortBy, sortOrder, {
      createdAt: 'createdAt',
    });

    const where: any = {
      hostId,
      isDeleted: 0,
    };
    if (filter.isFieldAppUser !== undefined) {
      where.isFieldAppUser = filter.isFieldAppUser;
    }
    if (filter.isAdminUser !== undefined) {
      where.isAdminUser = filter.isAdminUser;
    }

    if (filter.accountStatus) {
      where.accountStatus = filter.accountStatus;
    }

    if (filter.userId || filter.id) {
      filter.id = filter.userId || filter.id;
    }

    if (filter.designationId) {
      where.designationId = filter.designationId;
    }

    if (filter.name) {
      where.name = {
        [Op.like]: `%${filter.name.trim()}%`,
      };
    }
    if (filter.email) {
      where.email = {
        [Op.like]: `%${filter.email.trim()}%`,
      };
    }
    if (filter.mobile) {
      where.mobile = {
        [Op.like]: `%${filter.mobile}%`,
      };
    }

    if (filter.searchKey?.trim()) {
      const searchKey = filter.searchKey.trim();

      where[Op.or] = [
        {
          name: {
            [Op.like]: `%${searchKey}%`,
          },
        },
        {
          email: {
            [Op.like]: `%${searchKey}%`,
          },
        },
        {
          mobile: {
            [Op.like]: `%${searchKey}%`,
          },
        },
      ];
    }

    if (filter.joiningDate) {
      const { from, to } = filter.joiningDate;
      if (from && to) {
        where.joiningDate = {
          [Op.between]: [from, to],
        };
      }
    }

    const roleFilter: any = {
      isDeleted: 0,
    };
    if (filter.roleCode) {
      roleFilter.roleCode = filter.roleCode;
    }

    const query: FindAndCountOptions<UserInstance> = {
      attributes: {
        exclude: [
          'id',
          'roleId',
          'designationId',
          'password',
          'reportingManagerId',
          'isDeleted',
          'deletedAt',
        ],
        include: [
          [db.Sequelize.col('User.id'), 'userId'],
          [db.Sequelize.literal(ROLE_NAME_SUBQUERY), 'role'],
          [db.Sequelize.col('designations.name'), 'designation'],
        ],
      },
      where: applyUserAccessScope(where, params.userAccess, 'id'),
      include: [
        {
          attributes: ['settingName', 'settingValue', 'isEnabled'],
          model: UserSettings,
          where: {
            isDeleted: 0,
          },
          as: 'settings',
          required: false,
        },
        {
          attributes: [],
          model: Role,
          where: roleFilter,
          as: 'roles',
          required: false,
        },
        {
          attributes: [],
          model: Designation,
          where: {
            isDeleted: 0,
          },
          as: 'designations',
          required: true,
        },
        {
          attributes: {
            exclude: ['id', 'hostId', 'userId'],
          },
          model: UserDevice,
          as: 'device',
          where: {
            isActive: 1,
          },
          required: false,
          include: [
            {
              attributes: { exclude: ['isDeleted', 'deletedAt'] },
              model: UserDeviceHealth,
              as: 'deviceHealth',
              where: {
                isDeleted: 0,
              },
              on: {
                [Op.and]: [
                  db.Sequelize.where(
                    db.Sequelize.fn('BINARY', db.Sequelize.col('device->deviceHealth.deviceId')),
                    Op.eq,
                    db.Sequelize.fn('BINARY', db.Sequelize.col('device.deviceId'))
                  ),
                  db.Sequelize.where(
                    db.Sequelize.col('device->deviceHealth.hostId'),
                    Op.eq,
                    db.Sequelize.col('device.hostId')
                  ),
                  db.Sequelize.where(
                    db.Sequelize.col('device->deviceHealth.userId'),
                    Op.eq,
                    db.Sequelize.col('device.userId')
                  ),
                ],
              },
              required: false,
            },
          ],
        },
        {
          attributes: ['name'],
          model: HolidayCalendar,
          where: {
            isDeleted: 0,
          },
          as: 'holidayCalendar',
          required: false,
        },
        {
          model: UserAttendanceSite,
          as: 'userAttendanceSites',
          required: false,
          attributes: ['attendanceSiteId'],
          where: {
            isDeleted: 0,
            isEnabled: 1,
          },
          include: [
            {
              model: AttendanceSite,
              as: 'attendanceSite',
              required: false,
              attributes: ['latitude', 'longitude', 'radiusMeters', 'siteName'],
              where: {
                isDeleted: 0,
                isEnabled: 1,
              },
            },
          ],
        },
      ],
      order,
      raw: false,
      logging: console.log, // Enable logging for debugging
    };

    if (page && limit) {
      query.limit = limit;
      query.offset = offset;
      query.distinct = true;

      const { rows, count } = await User.findAndCountAll(query);
      //console.log("########################################## rows:", rows);

      const cleanedRows = rows.map((row) => {
        const jsonRow = row.toJSON() as any;
        if (jsonRow.settings && Array.isArray(jsonRow.settings)) {
          jsonRow.settings = jsonRow.settings.map((s: any) => ({
            settingName: s.settingName,
            settingValue: s.settingValue,
            isEnabled: s.isEnabled,
          }));
        }
        // Convert devices to plain object (single device per user)
        if (jsonRow.device && typeof jsonRow.device.toJSON === 'function') {
          jsonRow.device = jsonRow.device.toJSON();
        } else if (jsonRow.device) {
          jsonRow.device = jsonRow.device;
        } else {
          jsonRow.device = {};
        }
        normalizeUserDeviceHealth(jsonRow);
        jsonRow.holidayCalendarName = jsonRow.holidayCalendar?.name || null;
        delete jsonRow.holidayCalendar;
        normalizeUserAttendanceSites(jsonRow);
        return jsonRow;
      });

      return {
        data: cleanedRows as any,
        pagination: baseReportHelper.buildPagination(count, page, limit),
      };
    } else {
      const rows = await User.findAll(query);
      const cleanedRows = rows.map((row) => {
        const jsonRow = row.toJSON() as any;
        if (jsonRow.settings && Array.isArray(jsonRow.settings)) {
          jsonRow.settings = jsonRow.settings.map((s: any) => ({
            settingName: s.settingName,
            settingValue: s.settingValue,
            isEnabled: s.isEnabled,
          }));
        }
        // Convert devices to plain object (single device per user)
        if (jsonRow.device && typeof jsonRow.device.toJSON === 'function') {
          jsonRow.device = jsonRow.device.toJSON();
        } else if (jsonRow.device) {
          jsonRow.device = jsonRow.device;
        } else {
          jsonRow.device = {};
        }
        normalizeUserDeviceHealth(jsonRow);
        jsonRow.holidayCalendarName = jsonRow.holidayCalendar?.name || null;
        delete jsonRow.holidayCalendar;
        normalizeUserAttendanceSites(jsonRow);
        return jsonRow;
      });
      return {
        data: cleanedRows as any,
      };
    }
  }

  async getUserById(params: {
    hostId: number;
    userId: number;
    ignoreDeletedCheck?: boolean;
  }): Promise<any> {
    const { hostId, userId, ignoreDeletedCheck } = params;

    const where: any = {
      hostId,
      id: userId,
      ...(ignoreDeletedCheck ? {} : { isDeleted: 0 }),
    };

    const query: FindAndCountOptions<UserInstance> = {
      attributes: {
        exclude: ['id', 'roleId', 'password', 'reportingManagerId', 'deletedAt'],
        include: [
          [db.Sequelize.col('User.id'), 'userId'],
          [db.Sequelize.literal(ROLE_NAME_SUBQUERY), 'role'],
          [db.Sequelize.col('designations.name'), 'designation'],
        ],
      },
      where,
      include: [
        {
          attributes: ['settingName', 'settingValue', 'isEnabled'],
          model: UserSettings,
          where: {
            isDeleted: 0,
          },
          as: 'settings',
          required: false,
        },
        {
          attributes: [],
          model: Role,
          where: {
            isDeleted: 0,
          },
          as: 'roles',
          required: false,
        },
        {
          attributes: [],
          model: Designation,
          where: {
            isDeleted: 0,
          },
          as: 'designations',
          required: true,
        },
        {
          attributes: ['name'],
          model: HolidayCalendar,
          where: {
            isDeleted: 0,
          },
          as: 'holidayCalendar',
          required: false,
        },
        {
          attributes: {
            exclude: ['id', 'hostId', 'userId'],
          },
          model: UserDevice,
          as: 'device',
          where: {
            isActive: 1,
          },
          required: false,
        },
        {
          model: UserAttendanceSite,
          as: 'userAttendanceSites',
          required: false,
          attributes: ['attendanceSiteId'],
          where: {
            isDeleted: 0,
            isEnabled: 1,
          },
          include: [
            {
              model: AttendanceSite,
              as: 'attendanceSite',
              required: false,
              attributes: ['latitude', 'longitude', 'radiusMeters', 'siteName'],
              where: {
                isDeleted: 0,
                isEnabled: 1,
              },
            },
          ],
        },
      ],
      subQuery: false,
      raw: false,
      logging: console.log, // Enable logging for debugging
    };

    const data = await User.findOne(query);
    if (!data) {
      return {};
    }

    const jsonData = data.toJSON() as any;
    if (jsonData.settings && Array.isArray(jsonData.settings)) {
      jsonData.settings = jsonData.settings.map((s: any) => ({
        settingName: s.settingName,
        settingValue: s.settingValue,
        isEnabled: s.isEnabled,
      }));
    }
    // Convert devices to plain object (single device per user)
    if (jsonData.device && typeof jsonData.device.toJSON === 'function') {
      jsonData.device = jsonData.device.toJSON();
    } else if (jsonData.device) {
      jsonData.device = jsonData.device;
    } else {
      jsonData.device = {};
    }
    jsonData.holidayCalendarName = jsonData.holidayCalendar?.name || null;
    delete jsonData.holidayCalendar;

    normalizeUserAttendanceSites(jsonData);

    return jsonData;
  }

  async getDesignations(params: {
    hostId: number;
    page?: number;
    limit?: number;
    filter?: any;
    sortBy?: CommonReportSortBy;
    sortOrder?: ReportSortDirection;
  }): Promise<ReportResponse<any>> {
    const { hostId, page, limit, filter = {}, sortBy, sortOrder } = params;
    const { offset } = baseReportHelper.normalizePagination({ page, limit });
    const where: any = {
      hostId,
      isDeleted: 0,
    };
    if (filter.isEnabled !== undefined) {
      where.isEnabled = filter.isEnabled;
    } else {
      where.isEnabled = 1;
    }
    if (filter.name) {
      where.name = {
        [Op.like]: `%${filter.name.trim()}%`,
      };
    }
    if (filter.excludeId) {
      where.id = {
        [Op.ne]: filter.excludeId,
      };
    }
    const query: FindAndCountOptions<any> = {
      attributes: {
        exclude: ['isEnabled', 'isDeleted', 'deletedAt', 'createdAt', 'updatedAt'],
      },
      where,
      raw: true,
      logging: console.log, // Enable logging for debugging
    };
    if (sortBy && sortOrder) {
      query.order = buildCommonReportOrder(sortBy, sortOrder, {
        createdAt: 'createdAt',
      });
    }

    if (page && limit) {
      query.limit = limit;
      query.offset = offset;

      const { rows, count } = await Designation.findAndCountAll(query);

      return {
        data: rows,
        pagination: baseReportHelper.buildPagination(count, page, limit),
      };
    } else {
      const rows = await Designation.findAll(query);
      return {
        data: rows,
      };
    }
  }

  async createAppUser(params: any): Promise<any> {
    const {
      hostId,
      createdByUserId,
      name,
      employeeCode,
      email,
      enteredMobileNumber,
      callingCode,
      mobile,
      dateOfBirth,
      password,
      reportingManagerId,
      roleId,
      designationId,
      profileImageUrl,
      joiningDate,
      accountStatus,
      createdAt,
      gender,
      addressLine1,
      addressLine2,
      landmark,
      countryName,
      countryIsoCode,
      stateName,
      stateIsoCode,
      city,
      district,
      pinCode,
      timezone,
      holidayCalendarId,
      leavePolicyId,
      isFieldAppUser,
      workLocation,
    } = params;
    const newUser = await User.create({
      hostId,
      createdByUserId,
      name,
      employeeCode,
      email,
      enteredMobileNumber,
      callingCode,
      mobile,
      password,
      dateOfBirth,
      reportingManagerId,
      roleId,
      designationId,
      profileImageUrl,
      joiningDate,
      accountStatus,
      accountStatusUpdatedAt: createdAt,
      gender,
      addressLine1,
      addressLine2,
      landmark,
      countryName,
      countryIsoCode,
      stateName,
      stateIsoCode,
      city,
      district,
      pinCode,
      timezone,
      holidayCalendarId,
      leavePolicyId,
      isFieldAppUser,
      workLocation,
      isDeleted: 0,
      createdAt,
    });

    return newUser;
  }

  async getUsersByFilter(filter: any): Promise<any> {
    if (!filter) {
      throw new Error('Filter is required');
    }
    const where: any = filter;

    // Ensure that isDeleted is always checked to be 0 unless explicitly provided in the filter
    if (!Object.prototype.hasOwnProperty.call(where, 'isDeleted')) {
      where.isDeleted = 0;
    }
    const users = await User.findAll({
      where,
      raw: true,
      logging: console.log, // Enable logging for debugging
    });
    return users || [];
  }

  async createUserSettings(params: {
    userId: number;
    settings: Array<{ settingName: string; settingValue: string; isEnabled?: number }>;
    createdAt?: number;
  }): Promise<any[]> {
    const { userId, settings, createdAt } = params;

    if (!settings || !Array.isArray(settings) || settings.length === 0) {
      return [];
    }

    if (!userId) {
      throw new Error('userId is required');
    }

    const now = createdAt || Date.now() / 1000; // Current Unix timestamp in seconds

    const records = settings.map((s) => ({
      userId,
      settingName: s.settingName,
      settingValue: s.settingValue,
      isEnabled: s.isEnabled || 1, // Default to 1 if not provided
      isDeleted: 0,
      createdAt: now,
      updatedAt: now,
    }));

    const created = await UserSettings.bulkCreate(records);
    return created;
  }

  async updateUserSettings(params: {
    userId: number;
    settings: Array<{ settingName: string; settingValue: string; isEnabled?: number }>;
    updatedAt?: number;
  }): Promise<any[]> {
    const { userId, settings, updatedAt } = params;

    if (!userId) {
      throw new Error('userId is required');
    }

    const normalizedSettings = Array.isArray(settings) ? settings : [];
    const now = updatedAt || Date.now() / 1000;

    try {
      return await db.sequelize.transaction(async (transaction: any) => {
        const existingSettings = await UserSettings.findAll({
          where: { userId },
          order: [
            ['isDeleted', 'ASC'],
            ['updatedAt', 'DESC'],
            ['id', 'DESC'],
          ],
          transaction,
        });

        const existingByName = new Map<string, any>();
        existingSettings.forEach((setting) => {
          if (!existingByName.has(setting.settingName)) {
            existingByName.set(setting.settingName, setting);
          }
        });

        const payloadSettingNames = new Set(
          normalizedSettings.map((setting) => setting.settingName)
        );
        const savedSettings: any[] = [];

        for (const setting of normalizedSettings) {
          const existingSetting = existingByName.get(setting.settingName);

          if (existingSetting) {
            await existingSetting.update(
              {
                settingValue: setting.settingValue,
                isEnabled: setting.isEnabled ?? existingSetting.isEnabled ?? 1,
                isDeleted: 0,
                deletedAt: null,
                updatedAt: now,
              },
              { transaction }
            );
            savedSettings.push(existingSetting);
            continue;
          }

          const createdSetting = await UserSettings.create(
            {
              userId,
              settingName: setting.settingName,
              settingValue: setting.settingValue,
              isEnabled: setting.isEnabled ?? 1,
              isDeleted: 0,
              deletedAt: null,
              createdAt: now,
              updatedAt: now,
            },
            { transaction }
          );
          savedSettings.push(createdSetting);
        }

        const settingsToSoftDelete = existingSettings.filter(
          (setting) => setting.isDeleted === 0 && !payloadSettingNames.has(setting.settingName)
        );

        for (const setting of settingsToSoftDelete) {
          await setting.update(
            {
              isDeleted: 1,
              deletedAt: now,
              updatedAt: now,
            },
            { transaction }
          );
        }

        return savedSettings;
      });
    } catch (error) {
      throw error;
    }
  }

  async updateUserAttendanceSites(payload: {
    userId: number;
    attendanceSites: number[] | string;
    updatedAt?: number;
  }): Promise<any> {
    const { userId } = payload;
    const updatedAt = payload.updatedAt ?? DateTimeFormatUtil.getCurrentUnixTime();
    const locationIds = [...new Set(normalizeAttendanceSiteIds(payload.attendanceSites))];

    await db.sequelize.transaction(async (transaction: any) => {
      const existingLocations = await UserAttendanceSite.findAll({
        where: { userId },
        order: [
          ['isDeleted', 'ASC'],
          ['id', 'DESC'],
        ],
        transaction,
      });

      const existingByLocationId = new Map<number, any>();
      existingLocations.forEach((location) => {
        if (!existingByLocationId.has(location.attendanceSiteId)) {
          existingByLocationId.set(location.attendanceSiteId, location);
        }
      });

      const requestedLocationIds = new Set(locationIds);

      for (const location of existingLocations) {
        if (!requestedLocationIds.has(location.attendanceSiteId) && location.isDeleted === 0) {
          await location.update(
            {
              isDeleted: 1,
              deletedAt: updatedAt,
              updatedAt,
            },
            { transaction }
          );
        }
      }

      const newAttendanceSites: Array<Record<string, number | null>> = [];
      for (const locationId of locationIds) {
        const existingLocation = existingByLocationId.get(locationId);

        if (existingLocation) {
          await existingLocation.update(
            {
              isDeleted: 0,
              deletedAt: null,
              updatedAt,
            },
            { transaction }
          );
        } else {
          newAttendanceSites.push({
            userId,
            attendanceSiteId: locationId,
            isDeleted: 0,
            deletedAt: null,
            createdAt: updatedAt,
            updatedAt,
          });
        }
      }

      if (newAttendanceSites.length > 0) {
        await UserAttendanceSite.bulkCreate(newAttendanceSites, { transaction });
      }
    });

    return {
      userId,
      attendanceSites: locationIds,
      updatedAt,
    };
  }

  async updateAppUser(
    updateObj: { [key: string]: any },
    filter: { hostId: number; userId: number }
  ): Promise<any> {
    //console.log("###################### updateAppUser updateObj:", updateObj);
    if (!filter || !filter.hostId || !filter.userId) {
      throw new Error('hostId and userId are required for updating user');
    }

    if (!updateObj || Object.keys(updateObj).length === 0) {
      throw new Error('No fields provided for update');
    }

    const [updatedCount] = await User.update(
      {
        ...updateObj,
      },
      {
        where: {
          id: filter.userId,
          hostId: filter.hostId,
        },
        individualHooks: true,
      }
    );

    if (updatedCount === 0) {
      throw new Error('Failed to update app user');
    }

    return {
      id: filter.userId,
    };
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
    createdAt?: number;
  }): Promise<any> {
    const { hostId, userId, deviceId, ...deviceData } = payload;

    if (!deviceData.createdAt) {
      deviceData.createdAt = DateTimeFormatUtil.getCurrentUnixTime();
    }

    // Try to find existing device record
    const existingDevice = await UserDevice.findOne({
      where: {
        hostId,
        userId,
        deviceId,
      },
    });

    if (existingDevice) {
      // Update existing record
      await existingDevice.update({
        ...deviceData,
        isActive: 1,
      });
      return existingDevice;
    } else {
      // Create new record
      return await UserDevice.create({
        hostId,
        userId,
        deviceId,
        ...deviceData,
      });
    }
  }

  async createUserAttendanceSites(payload: {
    userId: number;
    attendanceSites: number[] | string;
    createdAt: number;
  }): Promise<any> {
    const { userId, attendanceSites, createdAt } = payload;
    const attendanceSiteIds = normalizeAttendanceSiteIds(attendanceSites);
    if (attendanceSiteIds.length === 0) {
      throw new Error('No attendance sites provided');
    }
    console.log(
      'Creating user attendance sites for userId:',
      userId,
      'attendanceSites:',
      attendanceSiteIds
    );

    const createdRecords = await UserAttendanceSite.bulkCreate(
      attendanceSiteIds.map((attendanceSiteId) => ({
        userId,
        attendanceSiteId: attendanceSiteId,
        createdAt,
      }))
    );

    return createdRecords;
  }

  async addDesignation(payload: { hostId: number; designation: string; createdByUserId: number }): Promise<any> {
    const { hostId, designation, createdByUserId } = payload;
    const result = await Designation.create({
      hostId,
      name: designation,
      createdAt: DateTimeFormatUtil.getCurrentUnixTime(),
      createdByUserId,
    });
    return result.toJSON();
  }

  async updateDesignation(payload: {
    hostId: number;
    designationId: number;
    designation: string;
  }): Promise<any> {
    const { hostId, designationId, designation } = payload;
    const [updatedCount] = await Designation.update(
      {
        name: designation,
        updatedAt: DateTimeFormatUtil.getCurrentUnixTime(),
      },
      {
        where: {
          id: designationId,
          hostId,
        },
      }
    );

    if (updatedCount === 0) {
      throw new Error('Failed to update designation');
    }

    return {
      designationId,
    };
  }

  async getTotalAppUsersCount(payload: { hostId: number }): Promise<number> {
    const { hostId } = payload;
    const count = await User.count({
      where: {
        hostId,
        isFieldAppUser: 1,
        accountStatus: 'ACTIVE',
        isDeleted: 0,
      },
    });
    return count;
  }
}

export default new usersRepository();
