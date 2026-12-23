import {
  AttendanceRepository,
  GpsHistoryRepository,
  type UserLastLocationUpsertPayload,
  VisitRepository,
  OrderRepository,
  OrderProductRepository,
  PaymentRepository,
  FeedbackRepository,
  ImageRepository,
  CustomerRepository,
  ProductRepository,
  UserDailySummaryRepository,
  VisitSummaryRepository,
  ActivityLogRepository,
  AppUpgradeRepository,
} from '../repositories';
import { type AppVersionCheckResult } from '../repositories/app-upgrade.repository';
import type { ActivityLogInput } from '../repositories/activity-log.repository';
import type { RevisedOrderInput } from '../types/revised-order.schema';
import type Order from '../../../models/schemas/Order';
import { createConfiguredError } from '../../../shared/utils/error.util';
import { ActivityModule, ACTIVITY_DESCRIPTION_KEYS } from '../../../config/activityLog';
import { User } from '../../../models';
import { resolveVisitLocalIdForRecord } from '../../../shared/utils/visit-local-id-resolver';
import userRepository from '../repositories/users.repository';
import { CommonUtil } from '../../../shared/utils/common.util';
import { DateTimeFormatUtil } from '../../../shared/utils/date-time-format.util';
import {
  type AttendanceShiftContext,
  buildAttendanceShiftMetrics,
  getAttendanceShiftContext,
} from '../../../shared/utils/attendance-shift.util';
import moment from 'moment-timezone';
import { CONFIG } from '../../../config/constants';
import { logger } from '../../../config/database';
import { Op, Transaction } from 'sequelize';
import {
  locationResolutionService,
  type LocationResolutionTarget,
} from '../../../infrastructure/background-jobs/services/location-resolution.service';
import { getRedisConnectionStatus } from '../../../infrastructure/background-jobs/config/redis.config';
import dashboardCacheInvalidationService, {
  type DashboardCacheInvalidationEvent,
} from '../../dashboard/services/dashboard-cache-invalidation.service';
import visitPlanService from '../../staff/services/visit-plan.service';
import beatPlanService from '../../staff/services/beat-plan.service';
import userDirectoryService from '../../auth/services/user-directory.service';

import { Country, State, City } from 'country-state-city';

const attendanceRepository = new AttendanceRepository();
const gpsHistoryRepository = new GpsHistoryRepository();
const visitRepository = new VisitRepository();
const orderRepository = new OrderRepository();
const orderProductRepository = new OrderProductRepository();
const paymentRepository = new PaymentRepository();
const feedbackRepository = new FeedbackRepository();
const imageRepository = new ImageRepository();
const customerRepository = new CustomerRepository();
const productRepository = new ProductRepository();
const userDailySummaryRepository = new UserDailySummaryRepository();
const visitSummaryRepository = new VisitSummaryRepository();
const activityLogRepository = new ActivityLogRepository();
const appUpgradeRepository = new AppUpgradeRepository();

interface SyncRecord {
  localId?: string;
  [key: string]: any;
}

interface SyncResult {
  success: Array<{ localId?: string; serverId: number; orderNumber?: string }>;
  failed: Array<{ localId?: string; error: string }>;
  updated: Array<{ localId?: string; serverId: number; orderNumber?: string }>;
}

interface SyncTransactionResult {
  status: 'created' | 'updated';
  serverId: number;
  persistedRecord: SyncRecord;
  previousRecord?: SyncRecord;
}

interface LocationSyncConfig extends LocationResolutionTarget {
  readonly recordId: number;
}

interface LocationFieldMap {
  latitudeField: string;
  longitudeField: string;
  locationTimeField: string;
  accuracyField?: string;
  altitudeField?: string;
  speedField?: string;
  providerField?: string;
  batteryPercentageField?: string;
  isChargingField?: string;
}

type ActivityLogFactory = (
  record: SyncRecord
) => Omit<ActivityLogInput, 'hostId' | 'userId' | 'entityId' | 'activityTime'> | null;

export class SyncService {
  private async logActivity(
    record: SyncRecord,
    factory: ActivityLogFactory,
    transaction: Transaction
  ): Promise<void> {
    const hostId = Number(record.hostId);
    const userId = Number(record.userId);
    const entityId = Number(record.id);

    if (
      !Number.isInteger(hostId) ||
      hostId <= 0 ||
      !Number.isInteger(userId) ||
      userId <= 0 ||
      !Number.isInteger(entityId) ||
      entityId <= 0
    ) {
      return;
    }

    const entry = factory(record);
    if (!entry) {
      return;
    }

    const activityTime = Number(
      (record as any).activityTime ??
        (record as any).dayoverTime ??
        (record as any).attendanceTime ??
        (record as any).checkOutTime ??
        (record as any).checkInTime ??
        (record as any).orderTime ??
        (record as any).paymentDate ??
        (record as any).feedbackTime ??
        (record as any).capturedAt ??
        Math.floor(Date.now() / 1000)
    );

    const userRow = await User.findOne({
      attributes: ['name'],
      where: { id: userId, hostId },
      transaction,
    });
    const employeeName: string | null = (userRow as any)?.name ?? null;

    await activityLogRepository.log(
      {
        hostId,
        userId,
        customerId: record.customerId
          ? Number(record.customerId)
          : entry.metadata.customerId
            ? Number(entry.metadata.customerId)
            : undefined,
        entityId,
        activityTime:
          Number.isFinite(activityTime) && activityTime > 0
            ? activityTime
            : Math.floor(Date.now() / 1000),
        ...entry,
        metadata: { employeeName, ...entry.metadata },
      },
      transaction
    );
  }

  private toFiniteNumber(value: unknown): number | null {
    if (value === undefined || value === null || value === '') {
      return null;
    }

    const parsedValue = Number(value);
    return Number.isFinite(parsedValue) ? parsedValue : null;
  }

  private toPositiveInteger(value: unknown): number | null {
    const parsedValue = Number(value);
    if (!Number.isFinite(parsedValue) || parsedValue <= 0) {
      return null;
    }

    return Math.floor(parsedValue);
  }

  private async resolveCustomerId(
    customerId: unknown,
    hostId: unknown,
    transaction: Transaction
  ): Promise<number | undefined> {
    if (customerId === undefined || customerId === null || customerId === '') {
      return undefined;
    }

    if (typeof customerId === 'number') {
      if (!Number.isSafeInteger(customerId) || customerId <= 0) {
        throw new Error('customerId must be a positive integer or customer localId');
      }
      return customerId;
    }

    if (typeof customerId !== 'string') {
      throw new Error('customerId must be a positive integer or customer localId');
    }

    const normalizedCustomerId = customerId.trim();
    if (!normalizedCustomerId) {
      return undefined;
    }

    if (/^\d+$/.test(normalizedCustomerId)) {
      const numericCustomerId = Number(normalizedCustomerId);
      if (!Number.isSafeInteger(numericCustomerId) || numericCustomerId <= 0) {
        throw new Error('customerId must be a positive integer or customer localId');
      }
      return numericCustomerId;
    }

    const normalizedHostId = Number(hostId);
    if (!Number.isSafeInteger(normalizedHostId) || normalizedHostId <= 0) {
      throw new Error('A valid hostId is required to resolve customer localId');
    }

    const customer = await customerRepository.findByLocalId(
      normalizedHostId,
      normalizedCustomerId,
      transaction
    );
    if (!customer) {
      throw new Error(
        `Customer localId "${normalizedCustomerId}" was not found for hostId ${normalizedHostId}`
      );
    }

    return customer.id;
  }

  private async invalidateDashboardOverview(
    event: DashboardCacheInvalidationEvent,
    record: SyncRecord,
    previousRecord?: SyncRecord,
    timestampField?: string
  ): Promise<void> {
    const hostId = this.toPositiveInteger(record.hostId ?? previousRecord?.hostId);
    if (hostId === null) {
      return;
    }

    await dashboardCacheInvalidationService.invalidateOverview({
      hostId,
      event,
      occurredAt: timestampField ? record[timestampField] : undefined,
      previousOccurredAt: timestampField ? previousRecord?.[timestampField] : undefined,
    });
  }

  private buildLocationCandidate(
    source: SyncRecord,
    map: LocationFieldMap
  ): UserLastLocationUpsertPayload | null {
    const latitude = this.toFiniteNumber(source[map.latitudeField]);
    const longitude = this.toFiniteNumber(source[map.longitudeField]);

    if (latitude === null || longitude === null) {
      return null;
    }

    const locationTime =
      this.toPositiveInteger(source[map.locationTimeField]) || Math.floor(Date.now() / 1000);

    return {
      hostId: 0,
      userId: 0,
      latitude,
      longitude,
      locationTime,
      localId: typeof source.localId === 'string' ? source.localId : undefined,
      accuracy: map.accuracyField
        ? (this.toFiniteNumber(source[map.accuracyField]) ?? undefined)
        : undefined,
      altitude: map.altitudeField
        ? (this.toFiniteNumber(source[map.altitudeField]) ?? undefined)
        : undefined,
      speed: map.speedField
        ? (this.toFiniteNumber(source[map.speedField]) ?? undefined)
        : undefined,
      provider:
        map.providerField &&
        source[map.providerField] !== undefined &&
        source[map.providerField] !== null
          ? String(source[map.providerField])
          : undefined,
      batteryPercentage: map.batteryPercentageField
        ? (this.toFiniteNumber(source[map.batteryPercentageField]) ?? undefined)
        : undefined,
      isCharging: map.isChargingField
        ? (this.toPositiveInteger(source[map.isChargingField]) ?? undefined)
        : undefined,
    };
  }

  private resolveLatestLocationCandidate(
    record: SyncRecord,
    sourceRecord?: SyncRecord
  ): UserLastLocationUpsertPayload | null {
    const sources: SyncRecord[] = [record];
    if (sourceRecord) {
      sources.push(sourceRecord);
    }

    const maps: LocationFieldMap[] = [
      {
        latitudeField: 'latitude',
        longitudeField: 'longitude',
        locationTimeField: 'createdAt',
        accuracyField: 'accuracy',
        altitudeField: 'altitude',
        speedField: 'speed',
        providerField: 'provider',
        batteryPercentageField: 'batteryPercentage',
        isChargingField: 'isCharging',
      },
      {
        latitudeField: 'latitude',
        longitudeField: 'longitude',
        locationTimeField: 'locationTime',
        accuracyField: 'accuracy',
        altitudeField: 'altitude',
        speedField: 'speed',
        providerField: 'provider',
        batteryPercentageField: 'batteryPercentage',
        isChargingField: 'isCharging',
      },
      {
        latitudeField: 'attendanceLatitude',
        longitudeField: 'attendanceLongitude',
        locationTimeField: 'attendanceTime',
        accuracyField: 'attendanceLocationAccuracy',
        altitudeField: 'attendanceLocationAltitude',
        speedField: 'attendanceLocationSpeed',
        providerField: 'attendanceLocationProvider',
        batteryPercentageField: 'attendanceBatteryPercentage',
        isChargingField: 'isChargingOnAttendance',
      },
      {
        latitudeField: 'dayoverLatitude',
        longitudeField: 'dayoverLongitude',
        locationTimeField: 'dayoverTime',
        accuracyField: 'dayoverLocationAccuracy',
        altitudeField: 'dayoverLocationAltitude',
        speedField: 'dayoverLocationSpeed',
        providerField: 'dayoverLocationProvider',
        batteryPercentageField: 'dayoverBatteryPercentage',
        isChargingField: 'isChargingOnDayover',
      },
      {
        latitudeField: 'checkInLatitude',
        longitudeField: 'checkInLongitude',
        locationTimeField: 'checkInTime',
        accuracyField: 'checkInLocationAccuracy',
        altitudeField: 'checkInLocationAltitude',
        speedField: 'checkInLocationSpeed',
        providerField: 'checkInLocationProvider',
        batteryPercentageField: 'checkInBatteryPercentage',
        isChargingField: 'isChargingOnCheckIn',
      },
      {
        latitudeField: 'checkOutLatitude',
        longitudeField: 'checkOutLongitude',
        locationTimeField: 'checkOutTime',
        accuracyField: 'checkOutLocationAccuracy',
        altitudeField: 'checkOutLocationAltitude',
        speedField: 'checkOutLocationSpeed',
        providerField: 'checkOutLocationProvider',
        batteryPercentageField: 'checkOutBatteryPercentage',
        isChargingField: 'isChargingOnCheckOut',
      },
      {
        latitudeField: 'latitude',
        longitudeField: 'longitude',
        locationTimeField: 'orderTime',
      },
      {
        latitudeField: 'latitude',
        longitudeField: 'longitude',
        locationTimeField: 'paymentCaptureTime',
      },
      {
        latitudeField: 'latitude',
        longitudeField: 'longitude',
        locationTimeField: 'feedbackTime',
      },
      {
        latitudeField: 'latitude',
        longitudeField: 'longitude',
        locationTimeField: 'capturedAt',
      },
      {
        latitudeField: 'latitude',
        longitudeField: 'longitude',
        locationTimeField: 'activityTime',
      },
    ];

    const candidates: UserLastLocationUpsertPayload[] = [];

    for (const source of sources) {
      for (const map of maps) {
        const candidate = this.buildLocationCandidate(source, map);
        if (candidate) {
          candidates.push(candidate);
        }
      }
    }

    if (!candidates.length) {
      return null;
    }

    candidates.sort((a, b) => b.locationTime - a.locationTime);
    return candidates[0];
  }

  private async upsertUserLastLocationFromRecord(
    record: SyncRecord,
    transaction: Transaction,
    sourceRecord?: SyncRecord
  ): Promise<void> {
    const hostId = Number(record.hostId ?? sourceRecord?.hostId);
    const userId = Number(record.userId ?? sourceRecord?.userId);

    if (!Number.isInteger(hostId) || hostId <= 0 || !Number.isInteger(userId) || userId <= 0) {
      return;
    }

    const locationCandidate = this.resolveLatestLocationCandidate(record, sourceRecord);
    if (!locationCandidate) {
      return;
    }

    await gpsHistoryRepository.upsertUserLastLocation(
      {
        ...locationCandidate,
        hostId,
        userId,
      },
      transaction
    );
  }

  async syncData(
    repository: any,
    userId: number,
    records: SyncRecord[],
    afterPersist?: (
      record: SyncRecord,
      transaction: Transaction,
      previousRecord?: SyncRecord,
      sourceRecord?: SyncRecord
    ) => Promise<void>,
    afterCommit?: (record: SyncRecord, previousRecord?: SyncRecord) => Promise<void>
  ): Promise<SyncResult> {
    const results: SyncResult = {
      success: [],
      failed: [],
      updated: [],
    };

    for (const record of records) {
      try {
        const localId = record.localId;
        const now = Math.floor(Date.now() / 1000);
        const syncResult = await repository
          .getSequelize()
          .transaction(async (transaction: Transaction): Promise<SyncTransactionResult> => {
            const sourceRecord = { ...record };
            const customerId = await this.resolveCustomerId(
              sourceRecord.customerId,
              sourceRecord.hostId,
              transaction
            );
            if (customerId !== undefined) {
              sourceRecord.customerId = customerId;
            }
            const { localId: _localId, ...data } = sourceRecord;
            const instance = localId
              ? await repository.findOne({ userId, localId }, transaction)
              : null;

            if (instance) {
              const previousRecord = instance.toJSON();
              const updatedRecord = await repository.update(
                instance.id,
                {
                  ...data,
                  userId,
                  syncedAt: now,
                },
                transaction
              );

              if (!updatedRecord) {
                throw new Error(`Unable to update record ${instance.id}`);
              }

              const persistedRecord = updatedRecord.toJSON();
              await afterPersist?.(persistedRecord, transaction, previousRecord, sourceRecord);
              return { status: 'updated', serverId: instance.id, persistedRecord, previousRecord };
            }

            const newRecord = await repository.create(
              {
                ...data,
                userId,
                localId,
                syncedAt: now,
              },
              transaction
            );
            const persistedRecord = newRecord.toJSON();
            await afterPersist?.(persistedRecord, transaction, undefined, sourceRecord);
            return { status: 'created', serverId: newRecord.id, persistedRecord };
          });

        if (afterCommit) {
          await afterCommit(syncResult.persistedRecord, syncResult.previousRecord);
        }

        if (syncResult.status === 'updated') {
          results.updated.push({ localId, serverId: syncResult.serverId });
        } else {
          results.success.push({ localId, serverId: syncResult.serverId });
        }
      } catch (error: any) {
        results.failed.push({
          localId: record.localId,
          error: error.message,
        });
      }
    }

    return results;
  }

  /**
   * Resolves shift timings and early/late/overtime minutes from user & host settings
   * so they are persisted together with the attendance record.
   */
  private async enrichAttendanceRecords(
    userId: number,
    records: SyncRecord[]
  ): Promise<SyncRecord[]> {
    const contextByHostId = new Map<number, AttendanceShiftContext>();
    const enrichedRecords: SyncRecord[] = [];

    for (const record of records) {
      const hostId = this.toPositiveInteger(record.hostId);
      if (hostId === null) {
        enrichedRecords.push(record);
        continue;
      }

      let context = contextByHostId.get(hostId);
      if (!context) {
        context = await getAttendanceShiftContext(hostId, userId);
        contextByHostId.set(hostId, context);
      }

      // A dayover-only payload has no attendanceTime; fall back to the stored record.
      let attendanceTime = record.attendanceTime;
      if (this.toPositiveInteger(attendanceTime) === null && record.localId) {
        const existingRecord = await attendanceRepository.findOne({
          userId,
          localId: record.localId,
        } as any);
        attendanceTime = (existingRecord as any)?.attendanceTime;
      }

      enrichedRecords.push({
        ...record,
        ...buildAttendanceShiftMetrics(context, attendanceTime, record.dayoverTime),
      });
    }

    return enrichedRecords;
  }

  async syncAttendance(userId: number, records: SyncRecord[]): Promise<SyncResult> {
    return this.syncData(
      attendanceRepository,
      userId,
      await this.enrichAttendanceRecords(userId, records),
      async (record, transaction, previousRecord, sourceRecord) => {
        await this.syncUserDailySummary(record, transaction);
        await this.logActivity(
          record,
          (r) => ({
            module: previousRecord ? ActivityModule.DAYOVER : ActivityModule.ATTENDANCE,
            action: previousRecord ? 'DAYOVER_MARKED' : 'ATTENDANCE_MARKED',
            descriptionKey: previousRecord
              ? ACTIVITY_DESCRIPTION_KEYS.DAYOVER_MARKED
              : ACTIVITY_DESCRIPTION_KEYS.ATTENDANCE_MARKED,
            metadata: {
              attendanceTime: r.attendanceTime ?? null,
              dayoverTime: r.dayoverTime ?? null,
              workingHours: r.workingHours ?? null,
              attendanceStatus: r.attendanceStatus ?? null,
            },
          }),
          transaction
        );
        await this.upsertUserLastLocationFromRecord(record, transaction, sourceRecord);
      },
      async (record, previousRecord) => {
        await this.scheduleAttendanceLocationJobs(record, previousRecord);
        await this.invalidateDashboardOverview(
          previousRecord && record.dayoverTime ? 'dayover.changed' : 'attendance.changed',
          record,
          previousRecord,
          record.dayoverTime ? 'dayoverTime' : 'attendanceTime'
        );
      }
    );
  }

  private async scheduleAttendanceLocationJobs(
    record: SyncRecord,
    previousRecord?: SyncRecord
  ): Promise<void> {
    const locationTargets: ReadonlyArray<LocationSyncConfig> = [
      {
        recordId: Number(record.id),
        entityType: 'attendance',
        addressField: 'attendanceAddress',
        latitudeField: 'attendanceLatitude',
        longitudeField: 'attendanceLongitude',
      },
      {
        recordId: Number(record.id),
        entityType: 'attendance',
        addressField: 'dayoverAddress',
        latitudeField: 'dayoverLatitude',
        longitudeField: 'dayoverLongitude',
      },
    ];

    for (const target of locationTargets) {
      await this.scheduleLocationResolution(record, target);
    }
  }

  private async scheduleLocationResolution(
    record: SyncRecord,
    target: LocationSyncConfig
  ): Promise<void> {
    const recordId = Number(record.id ?? target.recordId);
    const hostId = Number(record.hostId);
    const userId = Number(record.userId);

    if (
      !Number.isInteger(recordId) ||
      recordId <= 0 ||
      !Number.isInteger(hostId) ||
      hostId <= 0 ||
      !Number.isInteger(userId) ||
      userId <= 0
    ) {
      return;
    }

    try {
      const dispatchedJob = await locationResolutionService.schedule({
        hostId,
        userId,
        recordId,
        entityType: target.entityType,
        addressField: target.addressField,
        latitudeField: target.latitudeField,
        longitudeField: target.longitudeField,
        record,
      });

      if (dispatchedJob) {
        logger.info('Location resolution job scheduled.', {
          recordId,
          hostId,
          userId,
          entityType: target.entityType,
          addressField: target.addressField,
          jobId: dispatchedJob.id,
          redisStatus: getRedisConnectionStatus(),
        });
      }
    } catch (error: any) {
      logger.error('Failed to schedule location resolution job.', {
        recordId,
        hostId,
        userId,
        entityType: target.entityType,
        addressField: target.addressField,
        error: error?.message || String(error),
        cause: error?.cause?.message || error?.cause || undefined,
        redisStatus: getRedisConnectionStatus(),
      });
    }
  }

  private async syncUserDailySummary(
    attendance: SyncRecord,
    transaction: Transaction
  ): Promise<void> {
    const hostId = Number(attendance.hostId);
    const attendanceTime = Number(attendance.attendanceTime);

    if (!Number.isInteger(hostId) || hostId <= 0) {
      throw new Error('hostId is required to sync the user daily summary');
    }

    if (!Number.isFinite(attendanceTime) || attendanceTime <= 0) {
      throw new Error('attendanceTime is required to sync the user daily summary');
    }

    const attendanceStatus = attendance.attendanceStatus;
    if (typeof attendanceStatus !== 'string' || !attendanceStatus) {
      throw new Error('attendanceStatus is required to sync the user daily summary');
    }

    const workingHours = Number(attendance.workingHours);
    const workingMinutes = Number.isFinite(workingHours) ? Math.round(workingHours * 60) : 0;
    const reportDate = moment
      .unix(attendanceTime)
      .tz(CONFIG.REPORTING.TIMEZONE)
      .startOf('day')
      .unix();
    const summaryData = {
      attendanceStatus,
      attendanceTime,
      dayoverTime: attendance.dayoverTime ?? null,
      workingMinutes,
    };
    const existingSummary = await userDailySummaryRepository.findByReportDate(
      hostId,
      Number(attendance.userId),
      reportDate,
      transaction
    );

    if (existingSummary) {
      await userDailySummaryRepository.update(existingSummary.id, summaryData as any, transaction);
      await this.refreshUserDailySummary(
        hostId,
        Number(attendance.userId),
        reportDate,
        transaction
      );
      return;
    }

    await userDailySummaryRepository.create(
      {
        hostId,
        userId: Number(attendance.userId),
        reportDate,
        ...summaryData,
      } as any,
      transaction
    );

    await this.refreshUserDailySummary(hostId, Number(attendance.userId), reportDate, transaction);
  }

  async syncGpsHistory(userId: number, records: SyncRecord[]): Promise<SyncResult> {
    return this.syncData(
      gpsHistoryRepository,
      userId,
      records,
      async (record, transaction, _previousRecord, sourceRecord) => {
        await this.upsertUserLastLocationFromRecord(record, transaction, sourceRecord);
      }
    );
  }

  async syncVisits(userId: number, records: SyncRecord[]): Promise<SyncResult> {
    const authenticatedUser = await User.findOne({
      where: { id: userId, isDeleted: 0 },
      attributes: ['id', 'hostId'],
    });
    if (!authenticatedUser) {
      throw new Error('Authenticated sync user was not found');
    }
    const hostId = Number(authenticatedUser.hostId);
    if (!Number.isSafeInteger(hostId) || hostId <= 0) {
      throw new Error('Authenticated sync user has no valid host');
    }

    return this.syncData(
      visitRepository,
      userId,
      records.map((record) => {
        const scopedRecord: SyncRecord = { ...record, hostId, userId };
        if (scopedRecord.beatPlanId == null) delete scopedRecord.beatPlanId;
        return scopedRecord;
      }),
      async (visit, transaction, previousVisit, sourceVisit) => {
        if (sourceVisit?.beatPlanId !== undefined) {
          await beatPlanService.validateVisitBeatPlan(hostId, sourceVisit.beatPlanId, transaction);
        }
        const scopedVisit = { ...visit, hostId, userId };
        const visitPlanLink = {
          ...scopedVisit,
          visitPlanId: sourceVisit?.visitPlanId,
        };
        await this.syncVisitSummaryForVisit(visit, transaction);
        await this.syncDailySummaryForActivity(visit, 'checkInTime', transaction, previousVisit);
        await visitPlanService.onExistingVisitCheckIn(
          hostId,
          visitPlanLink,
          userId,
          transaction
        );
        if (visit.checkOutTime) {
          await visitPlanService.onExistingVisitCompletion(
            hostId,
            visitPlanLink,
            userId,
            transaction
          );
        }
        await this.logActivity(
          visit,
          (r) => ({
            module: ActivityModule.VISIT,
            action: previousVisit ? 'VISIT_CHECKOUT' : 'VISIT_CHECKIN',
            descriptionKey: previousVisit
              ? ACTIVITY_DESCRIPTION_KEYS.VISIT_CHECKOUT
              : ACTIVITY_DESCRIPTION_KEYS.VISIT_CHECKIN,
            metadata: {
              checkInTime: r.checkInTime ?? null,
              checkOutTime: r.checkOutTime ?? null,
              customerId: r.customerId ?? null,
              customerName: r.customerName ?? null,
            },
          }),
          transaction
        );
        await this.upsertUserLastLocationFromRecord(visit, transaction, sourceVisit);
      },
      async (record, previousRecord) => {
        await this.scheduleVisitLocationJobs(record, previousRecord);
        await this.invalidateDashboardOverview(
          'visit.changed',
          record,
          previousRecord,
          'checkInTime'
        );
      }
    );
  }

  private async scheduleVisitLocationJobs(
    record: SyncRecord,
    previousRecord?: SyncRecord
  ): Promise<void> {
    const locationTargets: ReadonlyArray<LocationSyncConfig> = [
      {
        recordId: Number(record.id),
        entityType: 'visit',
        addressField: 'checkInAddress',
        latitudeField: 'checkInLatitude',
        longitudeField: 'checkInLongitude',
      },
      {
        recordId: Number(record.id),
        entityType: 'visit',
        addressField: 'checkOutAddress',
        latitudeField: 'checkOutLatitude',
        longitudeField: 'checkOutLongitude',
      },
    ];

    for (const target of locationTargets) {
      await this.scheduleLocationResolution(record, target);
    }
  }

  async syncOrders(userId: number, records: SyncRecord[]): Promise<SyncResult> {
    const results: SyncResult = {
      success: [],
      failed: [],
      updated: [],
    };

    for (const record of records) {
      try {
        const { localId, products, items, ...orderData } = record;
        const now = Math.floor(Date.now() / 1000);
        const orderProducts = Array.isArray(products)
          ? products
          : Array.isArray(items)
            ? items
            : undefined;
        const syncResult = await orderRepository
          .getSequelize()
          .transaction(async (transaction: Transaction) => {
            await resolveVisitLocalIdForRecord(userId, orderData, new Map(), transaction);
            const visitId = orderData.visitId;

            if (!visitId) {
              throw new Error('visitLocalId or visitId is required');
            }

            const {
              visitLocalId,
              orderNumber: _ignoredClientOrderNumber,
              isRevised: _ignoredIsRevised,
              revisedOrderId: _ignoredRevisedOrderId,
              ...orderPayload
            } = orderData;
            const resolvedOrderData: SyncRecord = {
              ...orderPayload,
              visitId,
            };
            const hostId = this.toPositiveInteger(resolvedOrderData.hostId);
            const instance =
              localId && hostId !== null
                ? await orderRepository.findForSync(hostId, userId, localId, transaction)
                : null;
            const previousOrder = instance?.toJSON();
            if (instance?.isRevised === 1) {
              // An offline replay should resolve to the current revision, not overwrite it.
              return {
                status: 'updated' as const,
                serverId: instance.id,
                persistedRecord: instance.toJSON(),
                previousRecord: previousOrder,
              };
            }
            const customerId = await this.resolveCustomerId(
              resolvedOrderData.customerId,
              resolvedOrderData.hostId,
              transaction
            );
            if (customerId !== undefined) {
              resolvedOrderData.customerId = customerId;
            }

            // The order number is always generated server-side; any value sent
            // by the app is ignored. Existing orders keep their number.
            let orderNumber = instance?.orderNumber;
            if (!orderNumber) {
              if (hostId === null) {
                throw new Error('hostId is required to generate the order number');
              }
              orderNumber = await this.generateNextOrderNumber(hostId, transaction);
            }
            const order = instance
              ? await orderRepository.update(
                  instance.id,
                  {
                    ...resolvedOrderData,
                    userId,
                    orderNumber,
                    syncedAt: now,
                  },
                  transaction
                )
              : await orderRepository.create(
                  {
                    ...resolvedOrderData,
                    userId,
                    localId,
                    orderNumber,
                    syncedAt: now,
                  },
                  transaction
                );

            if (!order) {
              throw new Error('Unable to save order');
            }

            if (orderProducts) {
              const resolvedOrderProducts: SyncRecord[] = orderProducts.map((product) => ({
                ...product,
                visitId,
                customerId: resolvedOrderData.customerId,
              }));

              await orderProductRepository.replaceForOrder(
                order.id,
                userId,
                resolvedOrderProducts,
                now,
                transaction
              );
            }

            await this.syncVisitSummaryForActivity(order.toJSON(), transaction, previousOrder);
            await this.syncDailySummaryForActivity(
              order.toJSON(),
              'orderTime',
              transaction,
              previousOrder
            );
            await this.logActivity(
              order.toJSON(),
              (r) => ({
                module: ActivityModule.ORDER,
                action: 'ORDER_CREATED',
                descriptionKey: ACTIVITY_DESCRIPTION_KEYS.ORDER_CREATED,
                metadata: {
                  orderTime: r.orderTime ?? null,
                  totalAmount: r.totalAmount ?? null,
                  employeeName: r.employeeName ?? orderData.employeeName ?? null,
                  customerId: r.customerId ?? orderData.customerId ?? null,
                  customerName: r.customerName ?? orderData.customerName ?? null,
                  customerCode: r.customerCode ?? orderData.customerCode ?? null,
                  customerType: r.customerType ?? orderData.customerType ?? null,
                },
              }),
              transaction
            );

            await this.upsertUserLastLocationFromRecord(order.toJSON(), transaction, record);

            return {
              status: instance ? ('updated' as const) : ('created' as const),
              serverId: order.id,
              persistedRecord: order.toJSON(),
              previousRecord: previousOrder,
            };
          });

        // Its commented out because the location resolution jobs are already scheduled in the syncVisitSummaryForActivity method, which is called above. Scheduling them again here would be redundant and could lead to unnecessary processing.
        //await this.scheduleOrderLocationJobs(syncResult.persistedRecord, syncResult.previousRecord);
        await this.invalidateDashboardOverview(
          'order.changed',
          syncResult.persistedRecord,
          syncResult.previousRecord,
          'orderTime'
        );

        if (syncResult.status === 'updated') {
          results.updated.push({
            localId,
            serverId: syncResult.serverId,
            orderNumber: syncResult.persistedRecord.orderNumber,
          });
        } else {
          results.success.push({
            localId,
            serverId: syncResult.serverId,
            orderNumber: syncResult.persistedRecord.orderNumber,
          });
        }
      } catch (error: any) {
        results.failed.push({
          localId: record.localId,
          error: error.message,
        });
      }
    }

    return results;
  }

  async reviseOrder(authenticatedHostId: number, input: RevisedOrderInput) {
    const {
      orderId,
      hostId,
      visitId,
      customerId,
      orderProducts,
      isDeleted: _isDeleted,
      ...details
    } = input;
    if (hostId !== authenticatedHostId) {
      throw createConfiguredError(
        'ORDER_HOST_MISMATCH',
        'hostId must match the authenticated host',
        403,
        'ORDER_HOST_MISMATCH'
      );
    }

    const result = await orderRepository.getSequelize().transaction(async (transaction) => {
      const order = await orderRepository.findForUpdate(orderId, hostId, transaction);
      if (!order) {
        throw createConfiguredError('ORDER_NOT_FOUND', 'Order not found', 404, 'ORDER_NOT_FOUND');
      }

      if (
        (visitId !== undefined && String(visitId) !== String(order.visitId)) ||
        (customerId !== undefined && String(customerId) !== String(order.customerId))
      ) {
        throw createConfiguredError(
          'IMMUTABLE_ORDER_LINKS',
          'visitId and customerId cannot be changed'
        );
      }

      const previousOrder = order.toJSON();
      const now = Math.floor(Date.now() / 1000);
      const lines = await this.resolveRevisedOrderProducts(order, orderProducts, transaction);
      const revisedOrder = await orderRepository.createRevision(order, details, now, transaction);
      const products = await orderProductRepository.createRevisedProducts(
        revisedOrder,
        lines,
        now,
        transaction
      );
      await orderRepository.markReplaced(order, revisedOrder.id, now, transaction);

      const data = revisedOrder.toJSON();
      await this.syncVisitSummaryForActivity(data, transaction, previousOrder);
      await this.syncDailySummaryForActivity(data, 'orderTime', transaction, previousOrder);

      return { data, previousOrder, products: products.map((product) => product.toJSON()) };
    });

    await this.invalidateDashboardOverview(
      'order.changed',
      result.data,
      result.previousOrder,
      'orderTime'
    );
    return {
      ...result.data,
      orderId: result.data.id,
      previousOrderId: result.previousOrder.id,
      orderProducts: result.products,
    };
  }

  private async resolveRevisedOrderProducts(
    order: Order,
    orderProducts: RevisedOrderInput['orderProducts'],
    transaction: Transaction
  ) {
    const activeProducts = await orderProductRepository.findForOrderUpdate(order, transaction);
    if (orderProducts === undefined) {
      return activeProducts.map((existing) => ({ existing }));
    }

    const availableLines = new Map(activeProducts.map((line) => [String(line.id), line]));
    const changedProductIds = new Set<number>();
    const lines = orderProducts.map((input) => {
      const key = String(input.id);
      const existing = availableLines.get(key);
      if (input.id !== undefined && !availableLines.delete(key)) {
        throw createConfiguredError(
          'INVALID_ORDER_PRODUCT_ID',
          'Each line id must be unique and belong to an active product line on this order'
        );
      }

      if (input.productId != null && String(input.productId) !== String(existing?.productId)) {
        changedProductIds.add(input.productId);
      }
      return { input, existing };
    });

    if (changedProductIds.size) {
      const activeIds = await productRepository.findActiveIds(
        order.hostId,
        [...changedProductIds],
        transaction
      );
      if ([...changedProductIds].some((id) => !activeIds.has(String(id)))) {
        throw createConfiguredError(
          'INVALID_ORDER_PRODUCT',
          'productId must reference a product in this host'
        );
      }
    }

    return lines;
  }

  private async generateNextOrderNumber(hostId: number, transaction: Transaction): Promise<string> {
    const prefix = CONFIG.ORDER.NUMBER_PREFIX;
    const lastOrderNumber = await orderRepository.findLastOrderNumber(hostId, transaction);
    const lastSequence = lastOrderNumber?.startsWith(prefix)
      ? Number.parseInt(lastOrderNumber.slice(prefix.length), 10)
      : Number.NaN;
    const nextSequence = Number.isFinite(lastSequence) ? lastSequence + 1 : 1;

    return `${prefix}${nextSequence}`;
  }

  private async scheduleOrderLocationJobs(
    record: SyncRecord,
    previousRecord?: SyncRecord
  ): Promise<void> {
    const locationTargets: ReadonlyArray<LocationSyncConfig> = [
      {
        recordId: Number(record.id),
        entityType: 'order',
        addressField: 'address',
        latitudeField: 'latitude',
        longitudeField: 'longitude',
      },
    ];

    for (const target of locationTargets) {
      await this.scheduleLocationResolution(record, target);
    }
  }

  async syncPayments(userId: number, records: SyncRecord[]): Promise<SyncResult> {
    return this.syncData(
      paymentRepository,
      userId,
      records,
      async (payment, transaction, previousPayment, sourceRecord) => {
        await this.syncVisitSummaryForActivity(payment, transaction, previousPayment);
        await this.syncDailySummaryForActivity(
          payment,
          'paymentDate',
          transaction,
          previousPayment
        );
        await this.logActivity(
          payment,
          (r) => ({
            module: ActivityModule.PAYMENT,
            action: 'PAYMENT_COLLECTED',
            descriptionKey: ACTIVITY_DESCRIPTION_KEYS.PAYMENT_COLLECTED,
            metadata: {
              paymentDate: r.paymentDate ?? null,
              amount: r.amount ?? null,
              employeeName: r.employeeName ?? sourceRecord?.employeeName ?? null,
              customerId: r.customerId ?? sourceRecord?.customerId ?? null,
              customerName: r.customerName ?? sourceRecord?.customerName ?? null,
              customerCode: r.customerCode ?? sourceRecord?.customerCode ?? null,
              customerType: r.customerType ?? sourceRecord?.customerType ?? null,
            },
          }),
          transaction
        );
        await this.upsertUserLastLocationFromRecord(payment, transaction, sourceRecord);
      },
      async (record, previousRecord) => {
        await this.invalidateDashboardOverview(
          'payment.changed',
          record,
          previousRecord,
          'paymentDate'
        );
      }
      // async (record, previousRecord) => {
      //   await this.schedulePaymentLocationJobs(record, previousRecord);
      // }
    );
    // The scheduling of payment location jobs is commented out because the location resolution jobs are already scheduled in the syncVisitSummaryForActivity method, which is called above. Scheduling them again here would be redundant and could lead to unnecessary processing.
  }

  private async schedulePaymentLocationJobs(
    record: SyncRecord,
    previousRecord?: SyncRecord
  ): Promise<void> {
    const locationTargets: ReadonlyArray<LocationSyncConfig> = [
      {
        recordId: Number(record.id),
        entityType: 'payment',
        addressField: 'address',
        latitudeField: 'latitude',
        longitudeField: 'longitude',
      },
    ];

    for (const target of locationTargets) {
      await this.scheduleLocationResolution(record, target);
    }
  }

  async syncFeedback(userId: number, records: SyncRecord[]): Promise<SyncResult> {
    return this.syncData(
      feedbackRepository,
      userId,
      records,
      async (feedback, transaction, previousFeedback, sourceFeedback) => {
        await this.syncVisitSummaryForActivity(feedback, transaction, previousFeedback);
        await this.syncDailySummaryForActivity(
          feedback,
          'feedbackTime',
          transaction,
          previousFeedback
        );
        await this.logActivity(
          feedback,
          (r) => ({
            module: ActivityModule.FEEDBACK,
            action: 'FEEDBACK_SUBMITTED',
            descriptionKey: ACTIVITY_DESCRIPTION_KEYS.FEEDBACK_SUBMITTED,
            metadata: {
              employeeName: r.employeeName ?? sourceFeedback?.employeeName ?? null,
              feedbackTime: r.feedbackTime ?? sourceFeedback?.feedbackTime ?? null,
              rating: r.rating ?? sourceFeedback?.rating ?? null,
              customerId: r.customerId ?? sourceFeedback?.customerId ?? null,
              customerName: r.customerName ?? sourceFeedback?.customerName ?? null,
              customerCode: r.customerCode ?? sourceFeedback?.customerCode ?? null,
              customerType: r.customerType ?? sourceFeedback?.customerType ?? null,
            },
          }),
          transaction
        );
        await this.upsertUserLastLocationFromRecord(feedback, transaction, sourceFeedback);
      },
      async (record, previousRecord) => {
        await this.invalidateDashboardOverview(
          'feedback.changed',
          record,
          previousRecord,
          'feedbackTime'
        );
      }
      // async (record, previousRecord) => {
      //   await this.scheduleFeedbackLocationJobs(record, previousRecord);
      // }
    );
    // The scheduling of feedback location jobs is commented out because the location resolution jobs are already scheduled in the syncVisitSummaryForActivity method, which is called above. Scheduling them again here would be redundant and could lead to unnecessary processing.
  }

  private async scheduleFeedbackLocationJobs(
    record: SyncRecord,
    previousRecord?: SyncRecord
  ): Promise<void> {
    const locationTargets: ReadonlyArray<LocationSyncConfig> = [
      {
        recordId: Number(record.id),
        entityType: 'feedback',
        addressField: 'address',
        latitudeField: 'latitude',
        longitudeField: 'longitude',
      },
    ];

    for (const target of locationTargets) {
      await this.scheduleLocationResolution(record, target);
    }
  }

  async syncImages(userId: number, records: SyncRecord[]): Promise<SyncResult> {
    return this.syncData(
      imageRepository,
      userId,
      records,
      async (image, transaction, previousImage, sourceRecord) => {
        await this.syncVisitSummaryForActivity(image, transaction, previousImage);
        await this.syncDailySummaryForActivity(image, 'capturedAt', transaction, previousImage);
        await this.logActivity(
          image,
          (r) => ({
            module: ActivityModule.IMAGE,
            action: 'IMAGE_UPLOADED',
            descriptionKey: ACTIVITY_DESCRIPTION_KEYS.IMAGE_UPLOADED,
            metadata: {
              capturedAt: r.capturedAt ?? null,
              employeeName: r.employeeName ?? sourceRecord?.employeeName ?? null,
              customerId: r.customerId ?? sourceRecord?.customerId ?? null,
              customerName: r.customerName ?? sourceRecord?.customerName ?? null,
              customerCode: r.customerCode ?? sourceRecord?.customerCode ?? null,
              customerType: r.customerType ?? sourceRecord?.customerType ?? null,
            },
          }),
          transaction
        );
        await this.upsertUserLastLocationFromRecord(image, transaction, sourceRecord);
      },
      async (record, previousRecord) => {
        await this.invalidateDashboardOverview(
          'image.changed',
          record,
          previousRecord,
          'capturedAt'
        );
      }
      // async (record, previousRecord) => {
      //   await this.scheduleImageLocationJobs(record, previousRecord);
      // }
    );
    // The scheduling of image location jobs is commented out because the location resolution jobs are already scheduled in the syncVisitSummaryForActivity method, which is called above. Scheduling them again here would be redundant and could lead to unnecessary processing.
  }

  private async scheduleImageLocationJobs(
    record: SyncRecord,
    previousRecord?: SyncRecord
  ): Promise<void> {
    const locationTargets: ReadonlyArray<LocationSyncConfig> = [
      {
        recordId: Number(record.id),
        entityType: 'image',
        addressField: 'address',
        latitudeField: 'latitude',
        longitudeField: 'longitude',
      },
    ];

    for (const target of locationTargets) {
      await this.scheduleLocationResolution(record, target);
    }
  }

  private async syncVisitSummaryForVisit(
    visit: SyncRecord,
    transaction: Transaction
  ): Promise<void> {
    const hostId = Number(visit.hostId);
    const userId = Number(visit.userId);
    const visitId = Number(visit.id);

    if (
      !Number.isInteger(hostId) ||
      hostId <= 0 ||
      !Number.isInteger(userId) ||
      userId <= 0 ||
      !Number.isInteger(visitId) ||
      visitId <= 0
    ) {
      throw new Error('hostId, userId, and visitId are required to sync the visit summary');
    }

    const summary = await visitSummaryRepository.findByVisit(hostId, userId, visitId, transaction);
    if (!summary) {
      await visitSummaryRepository.create({ hostId, userId, visitId } as any, transaction);
    }

    await this.refreshVisitSummary(hostId, userId, visitId, transaction);
  }

  private async syncVisitSummaryForActivity(
    record: SyncRecord,
    transaction: Transaction,
    previousRecord?: SyncRecord
  ): Promise<void> {
    const hostId = Number(record.hostId);
    const userId = Number(record.userId);
    const visitId = Number(record.visitId);

    if (
      !Number.isInteger(hostId) ||
      hostId <= 0 ||
      !Number.isInteger(userId) ||
      userId <= 0 ||
      !Number.isInteger(visitId) ||
      visitId <= 0
    ) {
      throw new Error('hostId, userId, and visitId are required to sync the visit summary');
    }

    await this.refreshVisitSummary(hostId, userId, visitId, transaction);

    if (previousRecord) {
      const previousHostId = Number(previousRecord.hostId);
      const previousUserId = Number(previousRecord.userId);
      const previousVisitId = Number(previousRecord.visitId);
      if (previousHostId !== hostId || previousUserId !== userId || previousVisitId !== visitId) {
        await this.refreshVisitSummary(
          previousHostId,
          previousUserId,
          previousVisitId,
          transaction
        );
      }
    }
  }

  private async refreshVisitSummary(
    hostId: number,
    userId: number,
    visitId: number,
    transaction: Transaction
  ): Promise<void> {
    const summary = await visitSummaryRepository.findByVisit(hostId, userId, visitId, transaction);
    if (!summary) {
      throw new Error(
        `Visit summary not found for visitId ${visitId}; sync the visit before its related activity`
      );
    }

    const where = { hostId, userId, visitId };
    const [orders, payments, feedbacks, images] = await Promise.all([
      orderRepository.findAll({ where: where as any, transaction }),
      paymentRepository.findAll({ where: where as any, transaction }),
      feedbackRepository.findAll({ where: where as any, transaction }),
      imageRepository.findAll({ where: where as any, transaction }),
    ]);
    const orderIds = orders.map((order) => order.id);
    const orderProducts = orderIds.length
      ? await orderProductRepository.findAll({
          where: { orderId: { [Op.in]: orderIds } } as any,
          transaction,
        })
      : [];
    const uniqueProducts = new Set(
      orderProducts.map((product: any) => product.productId ?? product.productName).filter(Boolean)
    );
    const total = (records: any[], field: string) =>
      records.reduce((sum, record) => sum + (Number(record[field]) || 0), 0);

    await visitSummaryRepository.update(
      summary.id,
      {
        totalOrders: orders.length,
        orderAmount: total(orders, 'totalAmount'),
        totalUniqueProducts: uniqueProducts.size,
        totalQuantity: total(orderProducts, 'quantity'),
        totalPayments: payments.length,
        paymentAmount: total(payments, 'amount'),
        totalFeedbacks: feedbacks.length,
        totalImages: images.length,
      } as any,
      transaction
    );
  }

  private async syncDailySummaryForActivity(
    record: SyncRecord,
    timestampField: string,
    transaction: Transaction,
    previousRecord?: SyncRecord
  ): Promise<void> {
    const hostId = Number(record.hostId);
    const userId = Number(record.userId);
    const timestamp = Number(record[timestampField]);

    if (
      !Number.isInteger(hostId) ||
      hostId <= 0 ||
      !Number.isInteger(userId) ||
      userId <= 0 ||
      !Number.isFinite(timestamp) ||
      timestamp <= 0
    ) {
      throw new Error(
        `hostId, userId, and ${timestampField} are required to sync the user daily summary`
      );
    }

    const reportDate = moment.unix(timestamp).tz(CONFIG.REPORTING.TIMEZONE).startOf('day').unix();
    await this.refreshUserDailySummary(hostId, userId, reportDate, transaction);

    if (previousRecord) {
      const previousTimestamp = Number(previousRecord[timestampField]);
      const previousHostId = Number(previousRecord.hostId);
      const previousUserId = Number(previousRecord.userId);
      if (Number.isFinite(previousTimestamp) && previousTimestamp > 0) {
        const previousReportDate = moment
          .unix(previousTimestamp)
          .tz(CONFIG.REPORTING.TIMEZONE)
          .startOf('day')
          .unix();

        if (
          previousReportDate !== reportDate ||
          previousHostId !== hostId ||
          previousUserId !== userId
        ) {
          await this.refreshUserDailySummary(
            previousHostId,
            previousUserId,
            previousReportDate,
            transaction
          );
        }
      }
    }
  }

  private async refreshUserDailySummary(
    hostId: number,
    userId: number,
    reportDate: number,
    transaction: Transaction
  ): Promise<void> {
    const summary = await userDailySummaryRepository.findByReportDate(
      hostId,
      userId,
      reportDate,
      transaction
    );

    // A daily summary is created from attendance. Activity synced before attendance
    // is picked up when that attendance record is subsequently synced.
    if (!summary) {
      return;
    }

    const nextReportDate = moment
      .unix(reportDate)
      .tz(CONFIG.REPORTING.TIMEZONE)
      .add(1, 'day')
      .unix();
    const dateRange = { [Op.gte]: reportDate, [Op.lt]: nextReportDate };
    const where = { hostId, userId };
    const [visits, orders, payments, feedbacks, images, totalCustomersCreated] = await Promise.all([
      visitRepository.findAll({ where: { ...where, checkInTime: dateRange } as any, transaction }),
      orderRepository.findAll({ where: { ...where, orderTime: dateRange } as any, transaction }),
      paymentRepository.findAll({
        where: { ...where, paymentDate: dateRange } as any,
        transaction,
      }),
      feedbackRepository.findAll({
        where: { ...where, feedbackTime: dateRange } as any,
        transaction,
      }),
      imageRepository.findAll({ where: { ...where, capturedAt: dateRange } as any, transaction }),
      customerRepository.countCreatedByUser(hostId, userId, reportDate, nextReportDate, transaction),
    ]);
    const orderIds = orders.map((order) => order.id);
    const orderProducts = orderIds.length
      ? await orderProductRepository.findAll({
          where: { orderId: { [Op.in]: orderIds } } as any,
          transaction,
        })
      : [];
    const uniqueProducts = new Set(
      orderProducts.map((product: any) => product.productId ?? product.productName).filter(Boolean)
    );
    const total = (records: any[], field: string) =>
      records.reduce((sum, record) => sum + (Number(record[field]) || 0), 0);

    await userDailySummaryRepository.update(
      summary.id,
      {
        totalVisits: visits.length,
        totalOrders: orders.length,
        orderAmount: total(orders, 'totalAmount'),
        totalUniqueProducts: uniqueProducts.size,
        totalQuantity: total(orderProducts, 'quantity'),
        totalPayments: payments.length,
        paymentAmount: total(payments, 'amount'),
        totalFeedbacks: feedbacks.length,
        totalImages: images.length,
        totalCustomersCreated,
      } as any,
      transaction
    );
  }

  async syncAll(userId: number, data: any): Promise<any> {
    const result: any = {};

    if (data.attendance?.length) {
      result.attendance = await this.syncAttendance(userId, data.attendance);
    }

    if (data.gpsHistory?.length) {
      result.gpsHistory = await this.syncGpsHistory(userId, data.gpsHistory);
    }

    if (data.visits?.length) {
      result.visits = await this.syncVisits(userId, data.visits);
    }

    if (data.orders?.length) {
      result.orders = await this.syncOrders(userId, data.orders);
    }

    if (data.payments?.length) {
      result.payments = await this.syncPayments(userId, data.payments);
    }

    if (data.feedback?.length) {
      result.feedback = await this.syncFeedback(userId, data.feedback);
    }

    if (data.images?.length) {
      result.images = await this.syncImages(userId, data.images);
    }

    return result;
  }

  async getUpdates(userId: number, lastSyncTime: number): Promise<any> {
    const updates: any = {};

    updates.attendance = await attendanceRepository.findAll({
      where: { userId, updatedAt: { $gt: lastSyncTime } } as any,
    });

    updates.gpsHistory = await gpsHistoryRepository.findAll({
      where: { userId, updatedAt: { $gt: lastSyncTime } } as any,
    });

    updates.visits = await visitRepository.findAll({
      where: { userId, updatedAt: { $gt: lastSyncTime } } as any,
    });

    updates.orders = await orderRepository.findAll({
      where: { userId, updatedAt: { $gt: lastSyncTime } } as any,
    });

    updates.payments = await paymentRepository.findAll({
      where: { userId, updatedAt: { $gt: lastSyncTime } } as any,
    });

    updates.feedback = await feedbackRepository.findAll({
      where: { userId, updatedAt: { $gt: lastSyncTime } } as any,
    });

    updates.images = await imageRepository.findAll({
      where: { userId, updatedAt: { $gt: lastSyncTime } } as any,
    });

    return updates;
  }

  async getSyncStatus(userId: number): Promise<any> {
    const counts = {
      attendance: await attendanceRepository.count({ userId } as any),
      gpsHistory: await gpsHistoryRepository.count({ userId } as any),
      visits: await visitRepository.count({ userId } as any),
      orders: await orderRepository.count({ userId } as any),
      payments: await paymentRepository.count({ userId } as any),
      feedback: await feedbackRepository.count({ userId } as any),
      images: await imageRepository.count({ userId } as any),
    };

    return {
      userId,
      counts,
      lastSyncTime: Math.floor(Date.now() / 1000),
    };
  }

  async getCustomers(payload: { userId: number; hostId: number }): Promise<any> {
    return await customerRepository.getCustomers(payload);
  }

  async getUsers(hostId: number) {
    return { users: await userDirectoryService.getFieldUsers(hostId, { allowedUserIds: null }) };
  }

  async getProducts(payload: { userId: number; hostId: number }): Promise<any> {
    return await productRepository.getProducts(payload);
  }

  async getUserDetails(payload: { userId: number; hostId: number }): Promise<any> {
    // Fetch user settings from the database or any other source
    const userDetails = await userRepository.getUserById(payload);
    //console.log('User details retrieved:', userDetails);
    return userDetails ? this.formatUserWithSettings(userDetails) : {};
  }

  private async formatUserWithSettings(user: {
    id: number;
    hostId: number;
    toJSON: () => any;
  }): Promise<unknown> {
    const userData = user as any;
    // Convert settings array to key-value object
    if (userData.settings && Array.isArray(userData.settings)) {
      userData.settings = CommonUtil.convertSettingsToObject(userData.settings);

      // If weeklyOffMask is present, convert it to weeklyOffDays and remove weeklyOffMask
      if (userData.settings?.weeklyOffMask) {
        userData.settings.weeklyOffDays = DateTimeFormatUtil.getWeeklyOffDays(
          userData.settings.weeklyOffMask
        );
        delete userData.settings.weeklyOffMask;
      }
    }
    return userData;
  }

  async getLocationsData(payload: { userId: number; hostId: number }): Promise<any> {
    const { hostId, userId } = payload;
    const userDetails = await userRepository.getUserById({ hostId, userId });

    const countryIsoCode = userDetails?.countryIsoCode || 'IN'; // Default to 'IN' if not set

    if (!countryIsoCode) {
      throw new Error('Country is not configured for this user.');
    }

    const normalizedCountryIsoCode = countryIsoCode.toUpperCase();

    /**
     * Get country
     */
    const country = Country.getCountryByCode(normalizedCountryIsoCode);

    if (!country) {
      throw new Error(`Invalid country ISO code: ${normalizedCountryIsoCode}`);
    }

    /**
     * Get all states of country
     */
    const states = State.getStatesOfCountry(normalizedCountryIsoCode);

    /**
     * Get all cities of all states
     */
    const cities: {
      name: string;
      stateIsoCode: string;
      countryIsoCode: string;
    }[] = [];

    for (const state of states) {
      const stateCities = City.getCitiesOfState(normalizedCountryIsoCode, state.isoCode);

      cities.push(
        ...stateCities.map((city) => ({
          name: city.name,
          stateIsoCode: city.stateCode,
          countryIsoCode: city.countryCode,
        }))
      );
    }

    return {
      country: {
        isoCode: country.isoCode,
        name: country.name,
        phoneCode: country.phonecode,
      },

      states: states.map((state) => ({
        isoCode: state.isoCode,
        name: state.name,
        countryIsoCode: state.countryCode,
      })),

      cities,
    };
  }

  async getCustomerTypes(payload: { hostId: number }): Promise<any> {
    const { hostId } = payload;

    const result = await customerRepository.getCustomerTypes({ hostId });
    return result;
  }

  async getTodayAttendance(payload: { hostId: number; userId: number }): Promise<any> {
    const { hostId, userId } = payload;

    if (!hostId || !userId) {
      throw new Error('Host ID and User ID are required.');
    }

    const userDetails = await this.getUserDetails({ hostId, userId });
    if (!userDetails) {
      throw new Error('User not found.');
    }

    const userTimeZone = userDetails.timezone || CONFIG.REPORTING.TIMEZONE;

    const currentDateInUnix = DateTimeFormatUtil.getCurrentDateRangeInUnix(userTimeZone);
    const attendance = await attendanceRepository.getTodayAttendance({
      hostId,
      userId,
      startTime: currentDateInUnix.start,
      endTime: currentDateInUnix.end,
    });

    if (!attendance) {
      return null;
    }

    return {
      hostId: attendance.hostId,
      localId: attendance.localId,
      autoDayover: attendance.autoDayover,
      dayoverTime: attendance.dayoverTime,
      vehicleType: attendance.vehicleType,
      dayoverImage: attendance.dayoverImage,
      employeeName: userDetails.name,
      workingHours: attendance.workingHours,
      attendanceTime: attendance.attendanceTime,
      dayoverRemarks: attendance.dayoverRemarks,
      attendanceImage: attendance.attendanceImage,
      dayoverLatitude: attendance.dayoverLatitude,
      vehicleCategory: attendance.vehicleCategory,
      attendanceStatus: attendance.attendanceStatus,
      dayoverLongitude: attendance.dayoverLongitude,
      attendanceRemarks: attendance.attendanceRemarks,
      attendanceLatitude: attendance.attendanceLatitude,
      attendanceLongitude: attendance.attendanceLongitude,
      isChargingOnDayover: attendance.isChargingOnDayover,
      dayoverLocationSpeed: attendance.dayoverLocationSpeed,
      dayoverOdometerReading: attendance.dayoverOdometerReading,
      dayoverOdometerImage: attendance.dayoverOdometerImage,
      isChargingOnAttendance: attendance.isChargingOnAttendance,
      attendanceLocationSpeed: attendance.attendanceLocationSpeed,
      dayoverLocationAccuracy: attendance.dayoverLocationAccuracy,
      dayoverLocationAltitude: attendance.dayoverLocationAltitude,
      dayoverLocationProvider: attendance.dayoverLocationProvider,
      dayoverBatteryPercentage: attendance.dayoverBatteryPercentage,
      attendanceOdometerReading: attendance.attendanceOdometerReading,
      attendanceLocationAccuracy: attendance.attendanceLocationAccuracy,
      attendanceLocationAltitude: attendance.attendanceLocationAltitude,
      attendanceLocationProvider: attendance.attendanceLocationProvider,
      attendanceOdometerImage: attendance.attendanceOdometerImage,
      attendanceBatteryPercentage: attendance.attendanceBatteryPercentage,
    };
  }

  async checkAppVersion({
    hostId,
    userId,
    versionCode,
    versionName,
    currentVersion,
    platform,
  }: {
    hostId: number;
    userId: number;
    versionCode?: number | null;
    versionName?: string | null;
    currentVersion?: string;
    platform?: 'ANDROID';
  }): Promise<AppVersionCheckResult> {
    if (!hostId || !userId) {
      throw new Error('Host ID and User ID are required.');
    }

    return appUpgradeRepository.checkAppVersion({
      hostId,
      userId,
      versionCode,
      versionName: versionName ?? currentVersion ?? null,
      platform,
    });
  }
}

export default new SyncService();
