import moment from 'moment-timezone';
import { createHash } from 'crypto';
import { Op, Transaction, UniqueConstraintError } from 'sequelize';
import db from '../../../models';
import { logger } from '../../../config/database';
import visitPlanRepository from '../repositories/visit-plan.repository';
import { getHostDateTimeSettings, type HostDateTimeSettings } from '../../../shared/utils/host-settings.util';
import { FIELD_FORMAT_CONFIG, formatDateTimeFieldsBySettings } from '../../../shared/utils/date-time-format.util';
import { createConfiguredError } from '../../../shared/utils/error.util';
import {
  applyUserAccessScope,
  isUserInAccessScope,
  type UserAccessScope,
} from '../../../shared/utils/user-access-scope.util';
import type { AuthRequest } from '../../../shared/types/auth.types';
import type VisitPlan from '../../../models/schemas/VisitPlan';
import type { VisitPlanAttributes, VisitPlanStatus } from '../../../models/schemas/VisitPlan';
import customerService from '../../master/services/customer.service';
import assignmentEligibilityService, { type AssignmentEligibilityAction } from '../../auth/services/assignment-eligibility.service';
import { buildTenantCacheKey, cache } from '../../../shared/cache';
import visitNotificationService, {
  type VisitPlanNotificationDetails,
  VisitNotificationService,
} from '../../notifications/visit/visitNotificationService';
import type {
  VisitDashboardCounts,
  VisitDashboardEmployee,
  VisitDashboardFilters,
  VisitDashboardResponse,
  VisitDashboardScope,
} from '../types/visit-dashboard.types';

interface AuthUser {
  id: number;
  hostId: number;
  isAdminUser?: number;
  isTeamLeader?: boolean;
  isFieldAppUser?: number;
  isSuperAdmin?: number;
  apiScope?: 'app' | 'admin';
  userAccess?: UserAccessScope;
}

interface CustomerIdentifiers {
  customerId?: unknown;
  customerLocalId?: unknown;
}

const VISIT_DATE_FORMAT_CONFIG: Record<string, 'date' | 'datetime'> = {
  ...FIELD_FORMAT_CONFIG,
  scheduledDate: 'date',
  oldScheduledDate: 'date',
  newScheduledDate: 'date',
};

export class VisitPlanService {
  constructor(
    private readonly notifications: Pick<
      VisitNotificationService,
      'notifyVisitScheduled' | 'notifyVisitRescheduled'
    > = visitNotificationService
  ) {}

  private async sendVisitNotification(
    event: 'VISIT_SCHEDULED' | 'VISIT_RESCHEDULED',
    visit: VisitPlanNotificationDetails,
    actorUserId: number
  ): Promise<void> {
    try {
      if (event === 'VISIT_SCHEDULED') {
        await this.notifications.notifyVisitScheduled(visit, actorUserId);
      } else {
        await this.notifications.notifyVisitRescheduled(visit, actorUserId);
      }
    } catch (error) {
      logger.error('Failed to trigger visit push notification', {
        hostId: visit.hostId,
        visitId: visit.id,
        recipientUserId: visit.assignedUserId,
        event,
        errorType: error instanceof Error ? error.name : 'UnknownError',
      });
    }
  }

  async dashboard(user: AuthUser, body: Record<string, unknown>): Promise<VisitDashboardResponse> {
    if (user.apiScope !== 'admin' || !this.isAdmin(user)) {
      throw createConfiguredError('FORBIDDEN', 'Admin access required', 403);
    }
    if (typeof body.hostId !== 'number' || !Number.isSafeInteger(body.hostId) || body.hostId <= 0) {
      throw createConfiguredError('VALIDATION_ERROR', 'hostId must be a positive integer', 400);
    }
    if (body.hostId !== user.hostId) {
      throw createConfiguredError('FORBIDDEN', 'hostId must match the authenticated host', 403);
    }
    const filters = this.dashboardFilters(body.filters);
    const { timeZone } = await this.visitDateTimeSettings(user.hostId);
    const start = filters.startDate
      ? moment.tz(filters.startDate, 'YYYY-MM-DD', true, timeZone)
      : null;
    const end = filters.endDate
      ? moment.tz(filters.endDate, 'YYYY-MM-DD', true, timeZone)
      : null;
    if ((start && !start.isValid()) || (end && !end.isValid()) || (start && end && start.isAfter(end))) {
      throw createConfiguredError('VALIDATION_ERROR', 'Invalid dashboard date range', 400);
    }
    const now = moment.tz(timeZone);
    const zones = await this.beatTimeZones(user.hostId);
    const scope: VisitDashboardScope = {
      hostId: user.hostId,
      startUnix: start ? start.startOf('day').unix() : null,
      endUnix: end ? end.add(1, 'day').startOf('day').unix() : null,
      today: now.clone().startOf('day').unix(),
      nowTime: now.format('HH:mm'),
      teamId: filters.teamId,
      userId: filters.userId,
      customerId: filters.customerId,
      allowedUserIds: this.userAccessScope(user).allowedUserIds,
      ...(zones.length ? {
        beatZones: zones.map((zone) => {
          const localNow = now.clone().tz(zone);
          const cutoff = this.localTimeCutoff(zone, now.unix(), true);
          return {
            timeZone: zone,
            startUnix: filters.startDate
              ? moment.tz(filters.startDate, 'YYYY-MM-DD', true, zone).startOf('day').unix() : null,
            endUnix: filters.endDate
              ? moment.tz(filters.endDate, 'YYYY-MM-DD', true, zone).add(1, 'day').startOf('day').unix() : null,
            today: localNow.clone().startOf('day').unix(),
            nowTime: cutoff.time,
            includeEqual: cutoff.includeEqual,
          };
        }),
      } : {}),
    };
    const key = buildTenantCacheKey({
      module: 'visits',
      resource: 'dashboard',
      hostId: user.hostId,
      version: 1,
      identifier: createHash('sha256').update(JSON.stringify({ ...scope, timeZone })).digest('hex'),
    });
    return cache.getOrSetWithLock(key, () =>
      this.buildDashboard(scope, filters, now.format('YYYY-MM-DD')), 30
    );
  }

  private dashboardFilters(value: unknown): VisitDashboardFilters {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw createConfiguredError('VALIDATION_ERROR', 'filters must be an object', 400);
    }
    const filters = value as Record<string, unknown>;
    const date = (key: 'startDate' | 'endDate'): string | null => {
      const dateValue = filters[key];
      if (dateValue === undefined || dateValue === null) return null;
      if (typeof dateValue !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateValue)) {
        throw createConfiguredError('VALIDATION_ERROR', `filters.${key} must be YYYY-MM-DD`, 400);
      }
      return dateValue;
    };
    const optionalId = (key: 'teamId' | 'userId' | 'customerId'): number | null => {
      const id = filters[key];
      if (id === undefined || id === null) return null;
      if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) {
        throw createConfiguredError('VALIDATION_ERROR', `filters.${key} must be a positive integer or null`, 400);
      }
      return id;
    };
    return {
      startDate: date('startDate'),
      endDate: date('endDate'),
      teamId: optionalId('teamId'),
      userId: optionalId('userId'),
      customerId: optionalId('customerId'),
    };
  }

  private async buildDashboard(
    scope: VisitDashboardScope,
    filters: VisitDashboardFilters,
    todayDate: string
  ): Promise<VisitDashboardResponse> {
    const rows = await visitPlanRepository.dashboard(scope);
    const totals: VisitDashboardCounts = {
      planned: 0, cancelled: 0, completed: 0, inProgress: 0, pending: 0, overdue: 0, upcoming: 0,
    };
    const today = { planned: 0, cancelled: 0, completed: 0, inProgress: 0, pending: 0 };
    const percentage = (completed: number, planned: number) =>
      planned === 0 ? 0 : Number(((completed / planned) * 100).toFixed(2));
    const items: VisitDashboardEmployee[] = [];
    for (const row of rows) {
      today.planned += Number(row.todayPlanned);
      today.cancelled += Number(row.todayCancelled);
      today.completed += Number(row.todayCompleted);
      today.inProgress += Number(row.todayInProgress);
      today.pending += Number(row.todayPending);
      const counts: VisitDashboardCounts = {
        planned: Number(row.planned),
        cancelled: Number(row.cancelled),
        completed: Number(row.completed),
        inProgress: Number(row.inProgress),
        pending: Number(row.pending),
        overdue: Number(row.overdue),
        upcoming: Number(row.upcoming),
      };
      for (const key of ['planned', 'cancelled', 'completed', 'inProgress', 'pending', 'overdue', 'upcoming'] as const) {
        totals[key] += counts[key];
      }
      if (counts.planned === 0 && counts.cancelled === 0) continue;
      items.push({
        userId: Number(row.userId),
        employeeName: row.employeeName,
        profileImage: row.profileImage,
        ...counts,
        completionPercentage: percentage(counts.completed, counts.planned),
      });
    }
    return {
      overallStats: {
        dateRange: { startDate: filters.startDate, endDate: filters.endDate },
        ...totals,
        planned: totals.inProgress + totals.pending,
        completionPercentage: percentage(totals.completed, totals.planned),
      },
      todayPerformance: {
        date: todayDate,
        ...today,
        completionPercentage: percentage(today.completed, today.planned),
      },
      employeeSummary: { total: items.length, items },
    };
  }

  private requireAppAccess(user: AuthUser): void {
    void user;
    return;
  }

  private toPositiveInteger(value: unknown): number | null {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }

  private validateTime(value: unknown): string | null {
    if (value === undefined || value === null || value === '') return null;
    if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
      throw createConfiguredError('VALIDATION_ERROR', 'scheduledTime must be in HH:mm format', 400);
    }
    return value;
  }

  private async visitDateTimeSettings(hostId: number): Promise<HostDateTimeSettings> {
    const settings = await getHostDateTimeSettings(hostId);
    const timeZone = moment.tz.zone(settings.timeZone) ? settings.timeZone : 'UTC';
    return { ...settings, timeZone };
  }

  private formatVisitResponse<T>(data: T, settings: HostDateTimeSettings): T {
    return formatDateTimeFieldsBySettings(data, settings, VISIT_DATE_FORMAT_CONFIG);
  }

  private validateBeatTimeZone(timeZone: string): string {
    if (!moment.tz.zone(timeZone)) throw new Error(`Invalid Beat Plan timezone: ${timeZone}`);
    return timeZone;
  }

  private async beatTimeZones(hostId: number, transaction?: Transaction): Promise<string[]> {
    const zones = await visitPlanRepository.beatTimeZones(hostId, transaction);
    return zones.map(({ timeZone }) => this.validateBeatTimeZone(timeZone));
  }

  private async settingsForVisit(
    hostId: number,
    beatPlanId: number | null | undefined,
    settings: HostDateTimeSettings,
    transaction?: Transaction
  ): Promise<HostDateTimeSettings> {
    if (beatPlanId == null) return settings;
    const plan = await visitPlanRepository.beatTimeZone(hostId, beatPlanId, transaction);
    if (!plan) throw new Error(`Beat Plan ${beatPlanId} not found for Visit Plan`);
    return { ...settings, timeZone: this.validateBeatTimeZone(plan.timeZone) };
  }

  private visitRow(
    row: { beatPlanId?: number | null; toJSON(): VisitPlanAttributes },
    settings: HostDateTimeSettings,
    creatorName = false
  ): { data: Record<string, unknown>; settings: HostDateTimeSettings } {
    const data: Record<string, unknown> = { ...row.toJSON() };
    const beat = data.beatPlan as { timeZone?: string; name?: string | null } | null | undefined;
    if (creatorName) {
      const creator = data.creator as { name?: string | null } | null | undefined;
      data.createdBy = row.beatPlanId != null ? (beat?.name ? `Beat Plan: ${beat.name}` : 'Beat Plan')
        : data.createdBy === null ? 'SYSTEM' : creator?.name ?? null;
      delete data.creator;
    }
    delete data.beatPlan;
    if (row.beatPlanId == null && !beat) return { data, settings };
    if (!beat?.timeZone) throw new Error('Beat Plan timezone not found for Visit Plan');
    const timeZone = this.validateBeatTimeZone(beat.timeZone);
    data.timeZone = timeZone;
    return { data, settings: { ...settings, timeZone } };
  }

  private beatZoneSelector(hostId: number, timeZone: string | null): Record<string, unknown> {
    if (timeZone === null) return { beatPlanId: null };
    return {
      beatPlanId: {
        [Op.in]: db.Sequelize.literal(
          `(SELECT id FROM wd_beat_plans WHERE hostId = ${db.sequelize.escape(hostId)} AND timeZone = ${db.sequelize.escape(timeZone)})`
        ),
      },
    };
  }

  private localTimeCutoff(timeZone: string, nowUnix: number, generated: boolean): {
    time: string;
    includeEqual: boolean;
  } {
    const now = moment.tz(nowUnix * 1000, timeZone);
    if (generated) {
      const zone = moment.tz.zone(timeZone);
      if (!zone) throw new Error(`Invalid Beat Plan timezone: ${timeZone}`);
      const index = zone.untils.findIndex((until) => now.valueOf() < until);
      if (index > 0) {
        // Ambiguous wall times use their first occurrence; during the repeat they have already elapsed.
        const transition = zone.untils[index - 1];
        const repeatedMinutes = zone.offsets[index] - zone.offsets[index - 1];
        const end = transition + repeatedMinutes * 60_000;
        if (repeatedMinutes > 0 && now.valueOf() < end) {
          const endLocal = moment.tz(end, timeZone);
          return {
            time: endLocal.isSame(now, 'day') ? endLocal.format('HH:mm') : '24:00',
            includeEqual: true,
          };
        }
      }
    }
    return { time: now.format('HH:mm'), includeEqual: !generated || now.second() === 0 };
  }

  private localLabelCondition(
    label: 'TODAY' | 'UPCOMING' | 'OVERDUE',
    timeZone: string,
    nowUnix: number,
    generated: boolean
  ): Record<string | symbol, unknown> {
    const now = moment.tz(nowUnix * 1000, timeZone);
    const today = now.clone().startOf('day').unix();
    const cutoff = this.localTimeCutoff(timeZone, nowUnix, generated);
    if (label === 'UPCOMING') return { scheduledDate: { [Op.gt]: today } };
    if (label === 'TODAY') {
      return {
        scheduledDate: today,
        [Op.or]: [
          { scheduledTime: null },
          { scheduledTime: { [cutoff.includeEqual ? Op.gte : Op.gt]: cutoff.time } },
        ],
      };
    }
    return {
      [Op.or]: [
        { scheduledDate: { [Op.lt]: today } },
        {
          scheduledDate: today,
          scheduledTime: { [Op.ne]: null, [cutoff.includeEqual ? Op.lt : Op.lte]: cutoff.time },
        },
      ],
    };
  }

  private zoneConditions(
    hostId: number,
    hostTimeZone: string,
    zones: string[],
    condition: (zone: string, generated: boolean) => Record<string | symbol, unknown>
  ): Record<symbol, unknown> {
    return {
      [Op.or]: [
        { ...this.beatZoneSelector(hostId, null), ...condition(hostTimeZone, false) },
        ...zones.map((zone) => ({ ...this.beatZoneSelector(hostId, zone), ...condition(zone, true) })),
      ],
    };
  }

  private preserveUnixScheduledDate(
    formatted: Record<string, unknown>,
    original: Record<string, unknown>
  ): void {
    if (original.scheduledDate === undefined || original.scheduledDate === null) return;
    formatted.scheduledDateFormatted = formatted.scheduledDate;
    formatted.scheduledDate = Number(original.scheduledDate);
  }

  private async hostToday(hostId: number): Promise<{ timeZone: string; today: number; dateTimeSettings: HostDateTimeSettings }> {
    const dateTimeSettings = await this.visitDateTimeSettings(hostId);
    const { timeZone } = dateTimeSettings;
    return {
      timeZone,
      today: moment.tz(timeZone).startOf('day').unix(),
      dateTimeSettings,
    };
  }

  private parseScheduledDate(dateValue: unknown, timeZone: string): number {
    if (typeof dateValue !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateValue)) {
      throw createConfiguredError('VALIDATION_ERROR', 'scheduledDate must be YYYY-MM-DD', 400);
    }
    const parsed = moment.tz(dateValue, 'YYYY-MM-DD', true, timeZone);
    if (!parsed.isValid()) {
      throw createConfiguredError('VALIDATION_ERROR', 'Invalid scheduledDate', 400);
    }
    return parsed.startOf('day').unix();
  }

  private validateGeneratedScheduledTime(
    beatPlanId: number | null | undefined,
    scheduledDate: number,
    scheduledTime: string | null,
    timeZone: string
  ): void {
    if (beatPlanId == null || scheduledTime === null) return;
    const date = moment.tz(scheduledDate * 1000, timeZone).format('YYYY-MM-DD');
    const parsed = moment.tz(`${date} ${scheduledTime}`, 'YYYY-MM-DD HH:mm', true, timeZone);
    if (!parsed.isValid() || parsed.format('YYYY-MM-DD HH:mm') !== `${date} ${scheduledTime}`) {
      throw createConfiguredError('VALIDATION_ERROR', 'scheduledTime does not exist in the Beat Plan timezone', 400);
    }
  }

  isOverdue(
    visit: { scheduledDate: number; scheduledTime?: string | null; status: VisitPlanStatus },
    nowUnix: number,
    timeZone: string
  ): boolean {
    if (visit.status !== 'SCHEDULED' && visit.status !== 'IN_PROGRESS') return false;
    if (!visit.scheduledTime) {
      const dayEnd = moment
        .tz(visit.scheduledDate * 1000, timeZone)
        .add(1, 'day')
        .startOf('day')
        .unix();
      return nowUnix >= dayEnd;
    }
    const deadline = moment.tz(
      `${moment.tz(visit.scheduledDate * 1000, timeZone).format('YYYY-MM-DD')} ${visit.scheduledTime}`,
      'YYYY-MM-DD HH:mm',
      true,
      timeZone
    ).unix();
    return nowUnix > deadline;
  }

  private isAdmin(user: AuthUser): boolean {
    return user.isAdminUser === 1 || user.isSuperAdmin === 1 ||
      (user.apiScope === 'admin' && user.isTeamLeader === true);
  }

  private isFieldOfficer(user: AuthUser): boolean {
    return user.isFieldAppUser === 1 && !this.isAdmin(user);
  }

  private userAccessScope(user: AuthUser): UserAccessScope {
    if (user.apiScope !== 'admin') return { allowedUserIds: null };
    if (!user.userAccess) {
      throw createConfiguredError('ADMIN_ACCESS_CONTEXT_REQUIRED', 'Valid admin access context is required', 500);
    }
    return user.userAccess;
  }

  private assertUserInScope(user: AuthUser, userId: number | string): void {
    const id = this.toPositiveInteger(userId);
    if (!id || !isUserInAccessScope(this.userAccessScope(user), id)) {
      throw createConfiguredError('FORBIDDEN', 'User is outside the allowed user scope', 403);
    }
  }

  private async ensureAssignmentEligible(
    user: AuthUser,
    assignedUserId: number,
    action: AssignmentEligibilityAction,
    transaction: Transaction
  ): Promise<void> {
    if (this.isAdmin(user)) return;
    if (!await assignmentEligibilityService.isUserEligible({
      hostId: user.hostId, actorId: user.id, targetUserId: assignedUserId, action, transaction,
    })) {
      throw createConfiguredError(
        'FORBIDDEN', `Assigned user is not eligible for ${action}`, 403, 'TEAM_ASSIGNMENT_FORBIDDEN'
      );
    }
  }

  private async assignVisitUserToCustomer(user: AuthUser, customerId: number, assignedUserId: number, transaction: Transaction): Promise<void> {
    await customerService.assignUserIfCustomerRestricted(
      user.hostId, customerId, assignedUserId, transaction,
      () => this.ensureAssignmentEligible(user, assignedUserId, 'CUSTOMER_ASSIGNMENT', transaction)
    );
  }

  private async ensureCustomerAccessible(
    user: AuthUser,
    customerId: number,
    transaction?: Transaction,
    lockAssignments = false
  ): Promise<void> {
    if (user.apiScope === 'admin' && this.isAdmin(user)) return;

    const assignments = await visitPlanRepository.findCustomerAssignments(
      user.hostId,
      customerId,
      transaction,
      lockAssignments
    );
    if (
      assignments.length > 0 &&
      !assignments.some((assignment) => Number(assignment.userId) === user.id)
    ) {
      if (this.isFieldOfficer(user)) {
        throw createConfiguredError(
          'FORBIDDEN',
          'Field officer is not assigned to this customer',
          403,
          'CUSTOMER_NOT_ASSIGNED_TO_FIELD_OFFICER'
        );
      }
      throw createConfiguredError('FORBIDDEN', 'Customer is not accessible to this app user', 403);
    }
  }

  private canAccessVisit(user: AuthUser, visit: { assignedUserId: number | string }): boolean {
    if (user.apiScope === 'admin') {
      const id = this.toPositiveInteger(visit.assignedUserId);
      return id !== null && isUserInAccessScope(this.userAccessScope(user), id);
    }
    if (this.isAdmin(user)) return true;
    if (this.isFieldOfficer(user)) return user.id === this.toPositiveInteger(visit.assignedUserId);
    return true;
  }

  private async resolveCustomer(hostId: number, identifiers: CustomerIdentifiers, transaction?: Transaction) {
    const suppliedId = this.toPositiveInteger(identifiers.customerId);
    if (suppliedId) {
      const customer = await visitPlanRepository.resolveCustomer(hostId, suppliedId, transaction);
      if (customer) return customer;
    }

    if (
      identifiers.customerLocalId !== undefined &&
      identifiers.customerLocalId !== null &&
      typeof identifiers.customerLocalId !== 'string'
    ) {
      throw createConfiguredError(
        'VALIDATION_ERROR',
        'customerLocalId must be a string',
        400
      );
    }
    const localValue =
      typeof identifiers.customerLocalId === 'string' && identifiers.customerLocalId.trim()
        ? identifiers.customerLocalId.trim()
        : null;
    if (localValue) {
      const customers = await visitPlanRepository.findCustomersByLocalId(hostId, localValue, transaction);
      if (customers.length > 1) {
        throw createConfiguredError(
          'VISIT_CUSTOMER_LOCAL_ID_AMBIGUOUS',
          'customerLocalId matches multiple customers',
          409,
          'CUSTOMER_LOCAL_ID_AMBIGUOUS'
        );
      }
      if (customers.length === 1) return customers[0];
    } else if (!suppliedId) {
      const invalidId = identifiers.customerId !== undefined && identifiers.customerId !== null;
      throw createConfiguredError(
        'VALIDATION_ERROR',
        invalidId ? 'customerId must be a positive integer' : 'customerId or customerLocalId is required',
        400
      );
    }
    throw createConfiguredError(
      'VISIT_CUSTOMER_NOT_FOUND',
      'Customer was not found',
      404,
      'CUSTOMER_NOT_FOUND'
    );
  }

  private async validateAssignedUser(
    hostId: number,
    assignedUserId: unknown,
    fallbackUser: AuthUser,
    customerId: number,
    transaction?: Transaction
  ): Promise<number> {
    let resolvedId = this.toPositiveInteger(assignedUserId);
    if (!resolvedId) {
      if (assignedUserId !== undefined && assignedUserId !== null) {
        throw createConfiguredError('VALIDATION_ERROR', 'assignedUserId must be a positive integer', 400);
      }
      if (this.isFieldOfficer(fallbackUser)) {
        resolvedId = fallbackUser.id;
      } else {
        const assignments = await visitPlanRepository.findCustomerAssignments(
          hostId,
          customerId,
          transaction,
          true
        );
        if (assignments.length === 1) resolvedId = Number(assignments[0].userId);
      }
    }
    if (!resolvedId) {
      throw createConfiguredError(
        'VALIDATION_ERROR',
        'assignedUserId is required',
        400,
        'ASSIGNED_USER_REQUIRED'
      );
    }
    if (fallbackUser.apiScope === 'admin') this.assertUserInScope(fallbackUser, resolvedId);
    const user = await visitPlanRepository.findUser(hostId, resolvedId, transaction, resolvedId !== fallbackUser.id);
    if (!user) {
      throw createConfiguredError(
        'VALIDATION_ERROR',
        'Assigned user was not found or is inactive',
        400,
        'ASSIGNED_USER_NOT_FOUND'
      );
    }
    if (
      Number(user.hostId) !== hostId ||
      Number(user.isDeleted) !== 0 ||
      user.accountStatus !== 'ACTIVE' ||
      (resolvedId !== fallbackUser.id && Number(user.isFieldAppUser) !== 1)
    ) {
      throw createConfiguredError(
        'VALIDATION_ERROR',
        'Assigned employee is inactive, deleted, disabled, or cannot use the app',
        400,
        'ASSIGNED_USER_INELIGIBLE'
      );
    }
    await this.ensureCustomerAccessible(fallbackUser, customerId, transaction, true);
    return resolvedId;
  }

  private scheduleRequestHash(body: Record<string, unknown>): string {
    const fields = ['customerId', 'customerLocalId', 'scheduledDate', 'scheduledTime', 'assignedUserId', 'remarks'];
    const payload = fields.map((field) => body[field] === undefined ? null : body[field]);
    return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  }

  private assertMatchingScheduleRequest(
    plan: { createdByUserId: number | null; idempotencyRequestHash?: string | null; isDeleted: number },
    user: AuthUser,
    requestHash: string
  ): void {
    if (Number(plan.createdByUserId) !== user.id || !plan.idempotencyRequestHash ||
        plan.idempotencyRequestHash !== requestHash || Number(plan.isDeleted) !== 0) {
      throw createConfiguredError('CONFLICT', 'Schedule request cannot be retried with this key', 409, 'SCHEDULE_IDEMPOTENCY_CONFLICT');
    }
  }

  async schedule(user: AuthUser, body: Record<string, unknown>) {
    this.requireAppAccess(user);
    const hostId = user.hostId;
    const idempotencyKey =
      typeof body.idempotencyKey === 'string' && body.idempotencyKey.trim()
        ? body.idempotencyKey.trim().slice(0, 100)
        : null;
    const requestHash = idempotencyKey ? this.scheduleRequestHash(body) : null;
    let notification: VisitPlanNotificationDetails | null = null;

    try {
      const result = await db.sequelize.transaction(async (transaction: Transaction) => {
        if (idempotencyKey) {
          const existing = await visitPlanRepository.findIdempotent(
            hostId,
            idempotencyKey,
            transaction
          );
          if (existing) {
            this.assertMatchingScheduleRequest(existing, user, requestHash!);
            if (user.apiScope === 'admin') this.assertUserInScope(user, existing.assignedUserId);
            await customerService.lockCustomerForAssignment(hostId, existing.customerId, transaction);
            await this.ensureCustomerAccessible(user, existing.customerId, transaction, true);
            return this.formatVisitResponse(existing.toJSON(), await this.visitDateTimeSettings(hostId));
          }
        }
        const customer = await this.resolveCustomer(hostId, body, transaction);
        await customerService.lockCustomerForAssignment(hostId, customer.id, transaction);
          const settings = await this.visitDateTimeSettings(hostId);
        const { timeZone } = settings;
        const scheduledDate = this.parseScheduledDate(body.scheduledDate, timeZone);
        const scheduledTime = this.validateTime(body.scheduledTime);
        const assignedUserId = await this.validateAssignedUser(
          hostId,
          body.assignedUserId,
          user,
          customer.id,
          transaction
        );
        await this.ensureAssignmentEligible(user, assignedUserId, 'SCHEDULE_VISIT', transaction);
        const duplicate = await visitPlanRepository.findDuplicate(
          hostId,
          customer.id,
          scheduledDate,
          undefined,
          transaction
        );
        await this.assignVisitUserToCustomer(user, customer.id, assignedUserId, transaction);
        const now = Math.floor(Date.now() / 1000);
        const plan = await visitPlanRepository.create(
          {
            hostId,
            customerId: customer.id,
            customerLocalId: customer.localId ? String(customer.localId) : null,
            assignedUserId,
            scheduledDate,
            scheduledTime,
            remarks: typeof body.remarks === 'string' ? body.remarks : null,
            status: 'SCHEDULED',
            idempotencyKey,
            idempotencyRequestHash: requestHash,
            createdAt: now,
            createdByUserId: user.id,
            updatedAt: now,
          },
          transaction
        );
        await visitPlanRepository.historyCreate(
          {
            hostId,
            visitId: plan.id,
            customerId: customer.id,
            eventType: 'VISIT_SCHEDULED',
            newScheduledDate: scheduledDate,
            newScheduledTime: scheduledTime,
            remarks: typeof body.remarks === 'string' ? body.remarks : null,
            performedBy: user.id,
            eventAt: now,
            createdAt: now,
            updatedAt: now,
          },
          transaction
        );
        if (Number(assignedUserId) !== user.id) {
          notification = {
            id: Number(plan.id),
            hostId,
            assignedUserId: Number(assignedUserId),
            customerId: customer.id,
            customerName: customer.customerName,
            scheduledDate,
            scheduledDateFormatted: moment.tz(scheduledDate * 1000, timeZone).format(settings.dateFormat),
            scheduledTime,
          };
        }
        const data = plan.toJSON();
        return this.formatVisitResponse({ ...data, duplicateActiveVisit: !!duplicate }, settings);
      });
      if (notification) {
        await this.sendVisitNotification('VISIT_SCHEDULED', notification, user.id);
      }
      return result;
    } catch (error) {
      if (idempotencyKey && error instanceof UniqueConstraintError) {
        const existing = await visitPlanRepository.findIdempotent(hostId, idempotencyKey);
        if (existing) {
          notification = null;
          this.assertMatchingScheduleRequest(existing, user, requestHash!);
          if (user.apiScope === 'admin') this.assertUserInScope(user, existing.assignedUserId);
          await this.ensureCustomerAccessible(user, existing.customerId);
          return this.formatVisitResponse(existing.toJSON(), await this.visitDateTimeSettings(hostId));
        }
      }
      throw error;
    }
  }

  async reschedule(user: AuthUser, body: Record<string, unknown>) {
    this.requireAppAccess(user);
    const hostId = user.hostId;
    const visitId = this.toPositiveInteger(body.visitId);
    if (!visitId) throw createConfiguredError('VALIDATION_ERROR', 'visitId is required', 400);
    const remarks = typeof body.remarks === 'string' ? body.remarks.trim() : '';
    if (!remarks) throw createConfiguredError('VALIDATION_ERROR', 'remarks are required', 400);
    let keyHash: string | null = null;
    let requestHash: string | null = null;
    if (body.idempotencyKey !== undefined && body.idempotencyKey !== null) {
      if (typeof body.idempotencyKey !== 'string' ||
          !body.idempotencyKey.trim() || body.idempotencyKey.trim().length > 100) {
        throw createConfiguredError('VALIDATION_ERROR', 'Invalid idempotency key', 400);
      }
      const assigned = body.assignedUserId === undefined ? 'unchanged' :
        body.assignedUserId === null ? 'default' : this.toPositiveInteger(body.assignedUserId);
      if (assigned === null) {
        throw createConfiguredError('VALIDATION_ERROR', 'assignedUserId must be a positive integer', 400);
      }
      this.parseScheduledDate(body.scheduledDate, 'UTC');
      const time = this.validateTime(body.scheduledTime);
      keyHash = createHash('sha256').update(body.idempotencyKey.trim()).digest('hex');
      requestHash = createHash('sha256').update(JSON.stringify([
        visitId, body.scheduledDate, time, assigned, remarks,
      ])).digest('hex');
    }

    const replay = async (
      operation: { visitId: number; requestHash: string; result: string },
      transaction?: Transaction
    ) => {
      if (Number(operation.visitId) !== visitId || operation.requestHash !== requestHash) {
        throw createConfiguredError('CONFLICT', 'Reschedule key does not match request', 409, 'RESCHEDULE_IDEMPOTENCY_CONFLICT');
      }
      const plan = await visitPlanRepository.findById(hostId, visitId, transaction, !!transaction);
      if (!plan) throw createConfiguredError('NOT_FOUND', 'Visit plan not found', 404);
      if (user.apiScope === 'admin') this.assertUserInScope(user, plan.assignedUserId);
      if (transaction) {
        await customerService.lockCustomerForAssignment(hostId, plan.customerId, transaction);
      }
      await this.ensureCustomerAccessible(user, plan.customerId, transaction, !!transaction);
      const result = JSON.parse(operation.result);
      if (user.apiScope === 'admin') this.assertUserInScope(user, result.assignedUserId);
      return result;
    };

    if (keyHash) {
      const existing = await visitPlanRepository.findRescheduleOperation(hostId, user.id, keyHash);
      if (existing) return replay(existing);
    }

    let notification: VisitPlanNotificationDetails | null = null;
    try {
      const result = await db.sequelize.transaction(async (transaction: Transaction) => {
      const plan = await visitPlanRepository.findById(hostId, visitId, transaction, true);
      if (!plan) throw createConfiguredError('NOT_FOUND', 'Visit plan not found', 404);
      if (user.apiScope === 'admin') this.assertUserInScope(user, plan.assignedUserId);
      if (keyHash) {
        const existing = await visitPlanRepository.findRescheduleOperation(hostId, user.id, keyHash, transaction);
        if (existing) return replay(existing, transaction);
      }
      await customerService.lockCustomerForAssignment(hostId, plan.customerId, transaction);
      await this.ensureCustomerAccessible(user, plan.customerId, transaction, true);
      if (plan.status !== 'SCHEDULED') {
        throw createConfiguredError('VISIT_INVALID_TRANSITION', 'Only scheduled visits can be rescheduled', 409);
      }
      const settings = await this.settingsForVisit(
        hostId, plan.beatPlanId, await this.visitDateTimeSettings(hostId), transaction
      );
      const { timeZone } = settings;
      const scheduledDate = this.parseScheduledDate(body.scheduledDate, timeZone);
      const scheduledTime = this.validateTime(body.scheduledTime);
      this.validateGeneratedScheduledTime(plan.beatPlanId, scheduledDate, scheduledTime, timeZone);
      const assignedUserId =
        body.assignedUserId === undefined
          ? plan.assignedUserId
          : await this.validateAssignedUser(hostId, body.assignedUserId, user, plan.customerId, transaction);
      if (user.apiScope === 'admin') this.assertUserInScope(user, assignedUserId);
      await this.ensureAssignmentEligible(user, Number(assignedUserId), 'RESCHEDULE_VISIT', transaction);
      if (Number(assignedUserId) !== Number(plan.assignedUserId)) {
        await this.assignVisitUserToCustomer(user, plan.customerId, assignedUserId, transaction);
      }
      const oldScheduledDate = plan.scheduledDate;
      const oldScheduledTime = plan.scheduledTime;
      const now = Math.floor(Date.now() / 1000);
      await visitPlanRepository.updateVisit(
        plan,
        {
          scheduledDate,
          scheduledTime,
          assignedUserId,
          remarks,
          rescheduleRevision: Number(plan.rescheduleRevision ?? 0) + 1,
          updatedAt: now,
        },
        transaction
      );
      await visitPlanRepository.historyCreate(
        {
          hostId,
          visitId: plan.id,
          customerId: plan.customerId,
          eventType: 'VISIT_RESCHEDULED',
          oldScheduledDate,
          newScheduledDate: scheduledDate,
          oldScheduledTime,
          newScheduledTime: scheduledTime,
          remarks,
          performedBy: user.id,
          eventAt: now,
          createdAt: now,
          updatedAt: now,
        },
        transaction
      );
      const result = this.formatVisitResponse({
        ...plan.toJSON(),
        ...(plan.beatPlanId == null ? {} : { timeZone: settings.timeZone }),
      }, settings);
      if (keyHash && requestHash) {
        await visitPlanRepository.createRescheduleOperation({
          hostId, userId: user.id, visitId, keyHash, requestHash,
          result: JSON.stringify(result), createdAt: now,
        }, transaction);
      }
      if (Number(assignedUserId) !== user.id) {
        const customer = await visitPlanRepository.resolveCustomer(hostId, plan.customerId, transaction);
        if (!customer) throw createConfiguredError('NOT_FOUND', 'Customer not found', 404);
        notification = {
          id: Number(plan.id),
          hostId,
          assignedUserId: Number(assignedUserId),
          customerId: Number(plan.customerId),
          customerName: customer.customerName,
          scheduledDate,
          scheduledDateFormatted: moment.tz(scheduledDate * 1000, timeZone).format(settings.dateFormat),
          scheduledTime,
        };
      }
      return result;
      });
      if (notification) {
        await this.sendVisitNotification('VISIT_RESCHEDULED', notification, user.id);
      }
      return result;
    } catch (error) {
      if (keyHash && error instanceof UniqueConstraintError) {
        notification = null;
        const existing = await visitPlanRepository.findRescheduleOperation(hostId, user.id, keyHash);
        if (existing) return replay(existing);
      }
      throw error;
    }
  }

  async reschedulePreparation(user: AuthUser, body: Record<string, unknown>) {
    this.requireAppAccess(user);
    const visitId = this.toPositiveInteger(body.visitId);
    if (!visitId) throw createConfiguredError('VALIDATION_ERROR', 'visitId is required', 400);
    const plan = await visitPlanRepository.findById(user.hostId, visitId);
    if (!plan) throw createConfiguredError('NOT_FOUND', 'Visit plan not found', 404);
    await this.ensureCustomerAccessible(user, plan.customerId);
    return {
      contractVersion: 2,
      hostId: user.hostId,
      userId: user.id,
      visitId,
      revision: Number(plan.rescheduleRevision),
    };
  }

  async rescheduleV2(user: AuthUser, body: Record<string, unknown>) {
    this.requireAppAccess(user);
    const visitId = this.toPositiveInteger(body.visitId);
    const assignedUserId = this.toPositiveInteger(body.assignedUserId);
    const expectedRevision = body.expectedRevision;
    const key = typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '';
    const remarks = typeof body.remarks === 'string' ? body.remarks.trim() : '';
    if (!visitId || !assignedUserId || !key || key.length > 100 || !remarks ||
        typeof expectedRevision !== 'number' || !Number.isSafeInteger(expectedRevision) ||
        expectedRevision < 0 || expectedRevision >= Number.MAX_SAFE_INTEGER) {
      throw createConfiguredError('VALIDATION_ERROR', 'Invalid reschedule request', 400);
    }
    this.parseScheduledDate(body.scheduledDate, 'UTC');
    const scheduledTime = this.validateTime(body.scheduledTime);
    const scheduledDate = body.scheduledDate as string;
    const keyHash = createHash('sha256').update(key).digest('hex');
    const request = { visitId, scheduledDate, scheduledTime, assignedUserId, remarks, expectedRevision };
    const requestHash = createHash('sha256').update(JSON.stringify([
      'reschedule-v2', visitId, scheduledDate, scheduledTime, assignedUserId, remarks, expectedRevision,
    ])).digest('hex');
    let notification: VisitPlanNotificationDetails | null = null;
    const replay = (operation: { visitId: number; requestHash: string; result: string }) => {
      if (Number(operation.visitId) !== visitId || operation.requestHash !== requestHash) {
        throw createConfiguredError('CONFLICT', 'Reschedule key does not match request', 409, 'RESCHEDULE_IDEMPOTENCY_CONFLICT');
      }
      return JSON.parse(operation.result);
    };

    const result = await db.sequelize.transaction(async (transaction: Transaction) => {
      const plan = await visitPlanRepository.findById(user.hostId, visitId, transaction, true);
      if (!plan) throw createConfiguredError('NOT_FOUND', 'Visit plan not found', 404);
      await customerService.lockCustomerForAssignment(user.hostId, plan.customerId, transaction);
      await this.ensureCustomerAccessible(user, plan.customerId, transaction, true);
      const existing = await visitPlanRepository.findRescheduleOperation(user.hostId, user.id, keyHash, transaction);
      if (existing) return replay(existing);

      const base = { contractVersion: 2, hostId: user.hostId, userId: user.id, key, request };
      let result: Record<string, unknown>;
      if (plan.status !== 'SCHEDULED' || Number(plan.rescheduleRevision) !== expectedRevision) {
        result = { ...base, outcome: 'rejected', reason: plan.status !== 'SCHEDULED' ? 'VISIT_INVALID_TRANSITION' : 'REVISION_CONFLICT' };
      } else {
        const settings = await this.settingsForVisit(
          user.hostId, plan.beatPlanId, await this.visitDateTimeSettings(user.hostId), transaction
        );
        const date = this.parseScheduledDate(scheduledDate, settings.timeZone);
        this.validateGeneratedScheduledTime(plan.beatPlanId, date, scheduledTime, settings.timeZone);
        const assignee = await this.validateAssignedUser(user.hostId, assignedUserId, user, plan.customerId, transaction);
        await this.ensureAssignmentEligible(user, assignee, 'RESCHEDULE_VISIT', transaction);
        if (Number(assignee) !== Number(plan.assignedUserId)) {
          await this.assignVisitUserToCustomer(user, plan.customerId, assignee, transaction);
        }
        const oldScheduledDate = plan.scheduledDate;
        const oldScheduledTime = plan.scheduledTime;
        const now = Math.floor(Date.now() / 1000);
        await visitPlanRepository.updateVisit(plan, {
          scheduledDate: date, scheduledTime, assignedUserId: assignee, remarks,
          rescheduleRevision: expectedRevision + 1, updatedAt: now,
        }, transaction);
        await visitPlanRepository.historyCreate({
          hostId: user.hostId, visitId, customerId: plan.customerId, eventType: 'VISIT_RESCHEDULED',
          oldScheduledDate, newScheduledDate: date, oldScheduledTime, newScheduledTime: scheduledTime,
          remarks, performedBy: user.id, eventAt: now, createdAt: now, updatedAt: now,
        }, transaction);
        result = {
          ...base,
          outcome: 'confirmed',
          applied: {
            scheduledDate: moment.tz(Number(plan.scheduledDate) * 1000, settings.timeZone).format('YYYY-MM-DD'),
            scheduledTime: plan.scheduledTime ?? null,
            assignedUserId: Number(plan.assignedUserId),
            remarks: plan.remarks,
            revision: Number(plan.rescheduleRevision),
          },
          visit: {
            ...this.formatVisitResponse(plan.toJSON(), settings),
            ...(plan.beatPlanId == null ? {} : { timeZone: settings.timeZone }),
            scheduledDate: moment.tz(Number(plan.scheduledDate) * 1000, settings.timeZone).format('YYYY-MM-DD'),
          },
        };
        if (Number(assignee) !== user.id) {
          const customer = await visitPlanRepository.resolveCustomer(user.hostId, plan.customerId, transaction);
          if (!customer) throw createConfiguredError('NOT_FOUND', 'Customer not found', 404);
          notification = {
            id: Number(plan.id),
            hostId: user.hostId,
            assignedUserId: Number(assignee),
            customerId: Number(plan.customerId),
            customerName: customer.customerName,
            scheduledDate: date,
            scheduledDateFormatted: moment.tz(date * 1000, settings.timeZone).format(settings.dateFormat),
            scheduledTime,
          };
        }
      }
      await visitPlanRepository.createRescheduleOperation({
        hostId: user.hostId, userId: user.id, visitId, keyHash, requestHash,
        result: JSON.stringify(result), createdAt: Math.floor(Date.now() / 1000),
      }, transaction);
      return result;
    });
    if (notification) {
      await this.sendVisitNotification('VISIT_RESCHEDULED', notification, user.id);
    }
    return result;
  }

  async cancelLockedVisit(
    plan: VisitPlan,
    remarks: string,
    now: number,
    transaction: Transaction,
    actor: { type: 'USER'; id: number } | { type: 'SYSTEM' }
  ): Promise<void> {
    if (plan.status !== 'SCHEDULED') {
      throw createConfiguredError('VISIT_INVALID_TRANSITION', 'Only scheduled visits can be cancelled', 409);
    }
    if (actor.type === 'SYSTEM' && (plan.beatPlanId == null || plan.beatPlanOccurrenceId == null)) {
      throw new Error('System reconciliation can cancel only generated visits');
    }
    await visitPlanRepository.updateVisit(plan, {
      status: 'CANCELLED', cancellationRemarks: remarks, cancelledAt: now, updatedAt: now,
      ...(actor.type === 'SYSTEM' ? { rescheduleRevision: Number(plan.rescheduleRevision) + 1 } : {}),
    }, transaction);
    await visitPlanRepository.historyCreate({
      hostId: plan.hostId, visitId: plan.id, customerId: plan.customerId,
      eventType: actor.type === 'SYSTEM' ? 'VISIT_BEAT_RECONCILED' : 'VISIT_CANCELLED',
      ...(actor.type === 'SYSTEM' ? { actorType: 'SYSTEM' } : {}),
      remarks, performedBy: actor.type === 'SYSTEM' ? null : actor.id,
      eventAt: now, createdAt: now, updatedAt: now,
    }, transaction);
  }

  async cancel(user: AuthUser, body: Record<string, unknown>) {
    this.requireAppAccess(user);
    const visitId = this.toPositiveInteger(body.visitId);
    if (!visitId) throw createConfiguredError('VALIDATION_ERROR', 'visitId is required', 400);
    const remarks = typeof body.remarks === 'string' ? body.remarks.trim() : '';
    if (!remarks) throw createConfiguredError('VALIDATION_ERROR', 'remarks are required', 400);
    return db.sequelize.transaction(async (transaction: Transaction) => {
      const plan = await visitPlanRepository.findById(user.hostId, visitId, transaction, true);
      if (!plan) throw createConfiguredError('NOT_FOUND', 'Visit plan not found', 404);
      if (!this.canAccessVisit(user, plan)) throw createConfiguredError('FORBIDDEN', 'Access denied', 403);
      await this.ensureCustomerAccessible(user, plan.customerId, transaction);
      const now = Math.floor(Date.now() / 1000);
      await this.cancelLockedVisit(plan, remarks, now, transaction, { type: 'USER', id: user.id });
      const settings = await this.settingsForVisit(
        user.hostId, plan.beatPlanId, await this.visitDateTimeSettings(user.hostId), transaction
      );
      return this.formatVisitResponse({
        ...plan.toJSON(),
        ...(plan.beatPlanId == null ? {} : { timeZone: settings.timeZone }),
      }, settings);
    });
  }

  private applyUserVisibility(user: AuthUser, where: Record<string, unknown>): void {
    if (this.isFieldOfficer(user)) {
      where.assignedUserId = user.id;
    }
  }

  private applyCustomerVisibility(
    user: AuthUser,
    hostId: number,
    where: Record<string, unknown>
  ): void {
    if (this.isAdmin(user) || this.isFieldOfficer(user)) return;
    const existing = (where as any)[Op.and];
    const visibility = db.Sequelize.literal(
      `EXISTS (SELECT 1 FROM wd_customers c LEFT JOIN wd_customer_user_assignments cua ` +
      `ON cua.customerId = c.id AND cua.hostId = ${hostId} AND cua.isDeleted = 0 ` +
      `WHERE c.id = VisitPlan.customerId AND c.hostId = ${hostId} AND c.isDeleted = 0 ` +
      `AND (cua.id IS NULL OR cua.userId = ${user.id}))`
    );
    (where as any)[Op.and] = existing
      ? [...(Array.isArray(existing) ? existing : [existing]), visibility]
      : [visibility];
  }

  private listFilters(user: AuthUser, body: Record<string, unknown>): Record<string, unknown> {
    if (user.apiScope !== 'admin') return body;
    if (body.filters === undefined) return {};
    if (!body.filters || typeof body.filters !== 'object' || Array.isArray(body.filters)) {
      throw createConfiguredError('VALIDATION_ERROR', 'filters must be an object', 400);
    }
    const filters = body.filters as Record<string, unknown>;
    if (filters.assignedUserId !== undefined && !this.toPositiveInteger(filters.assignedUserId)) {
      throw createConfiguredError('VALIDATION_ERROR', 'filters.assignedUserId must be a positive integer', 400);
    }
    if (filters.search !== undefined && typeof filters.search !== 'string') {
      throw createConfiguredError('VALIDATION_ERROR', 'filters.search must be a string', 400);
    }
    if (filters.status !== undefined && typeof filters.status !== 'string' && !Array.isArray(filters.status)) {
      throw createConfiguredError('VALIDATION_ERROR', 'filters.status must be a string or an array', 400);
    }
    return filters;
  }

  private visitStatusFilter(status: unknown) {
    if (Array.isArray(status)) {
      const statuses = status.filter(
        (value: unknown): value is VisitPlanStatus =>
          typeof value === 'string' &&
          ['SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'].includes(value)
      );
      if (statuses.length !== status.length) {
        throw createConfiguredError('VALIDATION_ERROR', 'status contains an invalid visit status', 400);
      }
      if (statuses.length) return { [Op.in]: statuses };
    } else if (typeof status === 'string') {
      if (!['SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'].includes(status)) {
        throw createConfiguredError('VALIDATION_ERROR', 'Invalid visit status', 400);
      }
      return status;
    }
    return undefined;
  }

  private plansStatusFilter(status: unknown) {
    if (status === 'ALL') return undefined;
    const statusMap = new Map<string, VisitPlanStatus>([
      ['PENDING', 'SCHEDULED'],
      ['IN_PROGRESS', 'IN_PROGRESS'],
      ['CANCELLED', 'CANCELLED'],
      ['COMPLETED', 'COMPLETED'],
    ]);
    if (Array.isArray(status)) {
      const statuses = status.map((value: unknown) =>
        typeof value === 'string' ? statusMap.get(value) : undefined
      );
      if (statuses.some((value) => value === undefined)) {
        throw createConfiguredError('VALIDATION_ERROR', 'status contains an invalid visit status', 400);
      }
      if (statuses.length) return { [Op.in]: statuses };
    } else if (typeof status === 'string') {
      const mappedStatus = statusMap.get(status);
      if (!mappedStatus) {
        throw createConfiguredError('VALIDATION_ERROR', 'Invalid visit status', 400);
      }
      return mappedStatus;
    }
    return undefined;
  }

  private plansLabel(
    visit: { scheduledDate: number | string; scheduledTime?: string | null; status: VisitPlanStatus },
    today: number,
    nowTime: string,
    includeEqual = true
  ): 'TODAY' | 'UPCOMING' | 'OVERDUE' | null {
    const scheduledDate = Number(visit.scheduledDate);
    if (scheduledDate === today && (!visit.scheduledTime ||
        (includeEqual ? visit.scheduledTime >= nowTime : visit.scheduledTime > nowTime))) {
      return 'TODAY';
    }
    if (scheduledDate > today) return 'UPCOMING';
    if (
      (visit.status === 'SCHEDULED' || visit.status === 'IN_PROGRESS') &&
      (scheduledDate < today || (scheduledDate === today && !!visit.scheduledTime &&
        (includeEqual ? visit.scheduledTime < nowTime : visit.scheduledTime <= nowTime)))
    ) {
      return 'OVERDUE';
    }
    return null;
  }

  private parsePlansDateFilter(value: unknown, field: 'fromDate' | 'tillDate', timeZone: string): number {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      throw createConfiguredError('VALIDATION_ERROR', `filters.${field} must be YYYY-MM-DD`, 400);
    }
    const parsed = moment.tz(value, 'YYYY-MM-DD', true, timeZone);
    if (!parsed.isValid()) {
      throw createConfiguredError('VALIDATION_ERROR', `filters.${field} must be a valid date`, 400);
    }
    return parsed.startOf('day').unix();
  }

  async list(user: AuthUser, body: Record<string, unknown>, mode: 'today' | 'upcoming') {
    this.requireAppAccess(user);
    const filters = this.listFilters(user, body);
    const hostId = user.hostId;
    const { timeZone, today, dateTimeSettings } = await this.hostToday(hostId);
    const now = moment.tz(timeZone);
    const nowTime = now.format('HH:mm');
    const zones = await this.beatTimeZones(hostId);
    const page = this.toPositiveInteger(body.page) ?? 1;
    const limit = Math.min(this.toPositiveInteger(body.limit) ?? 20, 100);
    const where: Record<string, unknown> = {};
    if (zones.length) {
      (where as Record<symbol, unknown>)[Op.and] = [this.zoneConditions(
        hostId, timeZone, zones,
        (zone, generated) => this.localLabelCondition(mode === 'today' ? 'TODAY' : 'UPCOMING', zone, now.unix(), generated)
      )];
    } else if (mode === 'today') {
      where.scheduledDate = today;
      (where as any)[Op.and] = [
        {
          [Op.or]: [
            { scheduledTime: null },
            { scheduledTime: { [Op.gte]: nowTime } },
          ],
        },
      ];
    } else {
      where.scheduledDate = { [Op.gt]: today };
    }
    const statusFilter = this.visitStatusFilter(filters.status);
    if (statusFilter !== undefined) where.status = statusFilter;
    if (this.toPositiveInteger(filters.assignedUserId)) {
      where.assignedUserId = this.toPositiveInteger(filters.assignedUserId);
    }
    if (typeof filters.search === 'string' && filters.search.trim()) {
      where['$customer.customerName$'] = { [Op.like]: `%${filters.search.trim()}%` };
    }
    this.applyUserVisibility(user, where);
    this.applyCustomerVisibility(user, hostId, where);
    const order: unknown[][] =
      mode === 'upcoming'
        ? [
            [db.Sequelize.literal('CASE WHEN scheduledTime IS NULL THEN 1 ELSE 0 END'), 'ASC'],
            ['scheduledDate', 'ASC'],
            ['scheduledTime', 'ASC'],
            ['createdAt', 'ASC'],
            ['id', 'ASC'],
          ]
        : [
            [db.Sequelize.literal('CASE WHEN scheduledTime IS NULL THEN 1 ELSE 0 END'), 'ASC'],
            ['scheduledDate', 'ASC'],
            ['scheduledTime', 'ASC'],
            ['createdAt', 'ASC'],
            ['id', 'ASC'],
          ];
    const result = await visitPlanRepository.findAndCount(
      hostId, applyUserAccessScope(where, this.userAccessScope(user), 'assignedUserId'),
      page, limit, order, true, user.apiScope === 'admin'
    );
    const rows = result.rows.map((row) => {
      const { data, settings } = this.visitRow(row, dateTimeSettings, user.apiScope === 'admin');
      data.overdue = false;
      data.hostTimeZone = timeZone;
      const formatted = this.formatVisitResponse(data, settings);
      this.preserveUnixScheduledDate(formatted, data);
      return formatted;
    });
    return {
      visits: rows,
      pagination: {
        total: result.count,
        page,
        limit,
        totalPages: Math.ceil(result.count / limit),
      },
      hostTimeZone: timeZone,
    };
  }

  async plans(user: AuthUser, body: Record<string, unknown>) {
    this.requireAppAccess(user);
    const filters = this.listFilters(user, body);
    const label = filters.label === 'ALL' ? undefined : filters.label;
    if (
      label !== undefined &&
      (typeof label !== 'string' || !['TODAY', 'UPCOMING', 'OVERDUE'].includes(label))
    ) {
      throw createConfiguredError('VALIDATION_ERROR', 'label must be TODAY, UPCOMING or OVERDUE', 400);
    }
    const statusFilter = this.plansStatusFilter(filters.status);
    const userId = filters.userId === undefined ? null : this.toPositiveInteger(filters.userId);
    if (filters.userId !== undefined && !userId) {
      throw createConfiguredError('VALIDATION_ERROR', 'filters.userId must be a positive integer', 400);
    }
    const customerId = filters.customerId === undefined ? null : this.toPositiveInteger(filters.customerId);
    if (filters.customerId !== undefined && !customerId) {
      throw createConfiguredError('VALIDATION_ERROR', 'filters.customerId must be a positive integer', 400);
    }
    const hostId = user.hostId;
    const { timeZone, today, dateTimeSettings } = await this.hostToday(hostId);
    const now = moment.tz(timeZone);
    const nowTime = now.format('HH:mm');
    const zones = await this.beatTimeZones(hostId);
    const fromDate = filters.fromDate === undefined
      ? null
      : this.parsePlansDateFilter(filters.fromDate, 'fromDate', timeZone);
    const tillDate = filters.tillDate === undefined
      ? null
      : this.parsePlansDateFilter(filters.tillDate, 'tillDate', timeZone);
    if (fromDate !== null && tillDate !== null && fromDate > tillDate) {
      throw createConfiguredError('VALIDATION_ERROR', 'filters.fromDate must not be after filters.tillDate', 400);
    }
    const page = this.toPositiveInteger(body.page) ?? 1;
    const limit = Math.min(this.toPositiveInteger(body.limit) ?? 20, 100);
    const where: Record<string, unknown> = {};
    const andConditions: Record<string | symbol, unknown>[] = [];
    if (zones.length && (label || fromDate !== null || tillDate !== null)) {
      andConditions.push(this.zoneConditions(hostId, timeZone, zones, (zone, generated) => {
        const conditions: Record<string | symbol, unknown>[] = [];
        if (label === 'TODAY') {
          conditions.push({ scheduledDate: moment.tz(now.unix() * 1000, zone).startOf('day').unix() });
        } else if (label === 'UPCOMING' || label === 'OVERDUE') {
          conditions.push(this.localLabelCondition(label, zone, now.unix(), generated));
        }
        const scheduledDate: Record<symbol, number> = {};
        if (fromDate !== null) {
          scheduledDate[Op.gte] = this.parsePlansDateFilter(filters.fromDate, 'fromDate', zone);
        }
        if (tillDate !== null) {
          scheduledDate[Op.lt] = moment.tz(filters.tillDate as string, 'YYYY-MM-DD', true, zone)
            .add(1, 'day').startOf('day').unix();
        }
        if (fromDate !== null || tillDate !== null) conditions.push({ scheduledDate });
        return { [Op.and]: conditions };
      }));
      if (label === 'OVERDUE') {
        if (statusFilter !== undefined) {
          where.status = statusFilter;
          andConditions.push({ status: { [Op.in]: ['SCHEDULED', 'IN_PROGRESS'] } });
        } else {
          where.status = { [Op.in]: ['SCHEDULED', 'IN_PROGRESS'] };
        }
      }
    } else if (label === 'TODAY') {
      andConditions.push({ scheduledDate: today });
    } else if (label === 'UPCOMING') {
      andConditions.push({ scheduledDate: { [Op.gt]: today } });
    } else if (label === 'OVERDUE') {
      (where as any)[Op.or] = [
        {
          scheduledTime: null,
          scheduledDate: { [Op.lt]: today },
        },
        {
          scheduledTime: { [Op.ne]: null },
          [Op.or]: [
            { scheduledDate: { [Op.lt]: today } },
            { scheduledDate: today, scheduledTime: { [Op.lt]: nowTime } },
          ],
        },
      ];
      if (statusFilter !== undefined) {
        where.status = statusFilter;
        andConditions.push({ status: { [Op.in]: ['SCHEDULED', 'IN_PROGRESS'] } });
      } else {
        where.status = { [Op.in]: ['SCHEDULED', 'IN_PROGRESS'] };
      }
    }

    if (!zones.length && (fromDate !== null || tillDate !== null)) {
      const scheduledDate: Record<symbol, number> = {};
      if (fromDate !== null) scheduledDate[Op.gte] = fromDate;
      if (tillDate !== null) {
        scheduledDate[Op.lt] = moment.tz(tillDate * 1000, timeZone).add(1, 'day').startOf('day').unix();
      }
      andConditions.push({ scheduledDate });
    }
    if (andConditions.length) (where as any)[Op.and] = andConditions;
    if (label !== 'OVERDUE' && statusFilter !== undefined) {
      where.status = statusFilter;
    }
    const assignedUserId = filters.assignedUserId === undefined
      ? null
      : this.toPositiveInteger(filters.assignedUserId);
    if (userId && assignedUserId && userId !== assignedUserId) {
      throw createConfiguredError('VALIDATION_ERROR', 'filters.userId and filters.assignedUserId must match', 400);
    }
    if (userId || assignedUserId) {
      where.assignedUserId = userId ?? assignedUserId;
    }
    if (customerId) where.customerId = customerId;
    if (typeof filters.search === 'string' && filters.search.trim()) {
      where['$customer.customerName$'] = { [Op.like]: `%${filters.search.trim()}%` };
    }
    this.applyUserVisibility(user, where);
    this.applyCustomerVisibility(user, hostId, where);

    const order: unknown[][] = [
      [db.Sequelize.literal('CASE WHEN scheduledTime IS NULL THEN 1 ELSE 0 END'), 'ASC'],
      ['scheduledDate', 'ASC'],
      ['scheduledTime', 'ASC'],
      ['createdAt', 'ASC'],
      ['id', 'ASC'],
    ];
    const result = await visitPlanRepository.findAndCount(
      hostId, applyUserAccessScope(where, this.userAccessScope(user), 'assignedUserId'),
      page, limit, order, true, user.apiScope === 'admin'
    );
    const rows = result.rows.map((row) => {
      const { data, settings } = this.visitRow(row, dateTimeSettings, user.apiScope === 'admin');
      const localNow = now.clone().tz(settings.timeZone);
      const cutoff = this.localTimeCutoff(settings.timeZone, now.unix(), data.timeZone !== undefined);
      const visitLabel = this.plansLabel(
        data as { scheduledDate: number | string; scheduledTime?: string | null; status: VisitPlanStatus },
        localNow.clone().startOf('day').unix(), cutoff.time, cutoff.includeEqual
      );
      data.label = visitLabel;
      data.overdue = visitLabel === 'OVERDUE';
      data.hostTimeZone = timeZone;
      const formatted = this.formatVisitResponse(data, settings);
      this.preserveUnixScheduledDate(formatted, data);
      return formatted;
    });
    return {
      visits: rows,
      pagination: {
        total: result.count,
        page,
        limit,
        totalPages: Math.ceil(result.count / limit),
      },
      hostTimeZone: timeZone,
    };
  }

  async overdue(user: AuthUser, body: Record<string, unknown>) {
    this.requireAppAccess(user);
    const filters = this.listFilters(user, body);
    const statusFilter = user.apiScope === 'admin' ? this.visitStatusFilter(filters.status) : undefined;
    const hostId = user.hostId;
    const { timeZone, dateTimeSettings } = await this.hostToday(hostId);
    const page = this.toPositiveInteger(body.page) ?? 1;
    const limit = Math.min(this.toPositiveInteger(body.limit) ?? 20, 100);
    const nowMoment = moment.tz(timeZone);
    const today = nowMoment.clone().startOf('day').unix();
    const nowTime = nowMoment.format('HH:mm');
    const zones = await this.beatTimeZones(hostId);

    const where: Record<string, unknown> = {
      ...(statusFilter !== undefined ? { [Op.and]: [{ status: statusFilter }] } : {}),
      [Op.or]: [
        {
          scheduledTime: null,
          scheduledDate: { [Op.lt]: today },
        },
        {
          scheduledTime: { [Op.ne]: null },
          [Op.or]: [
            { scheduledDate: { [Op.lt]: today } },
            {
              scheduledDate: today,
              scheduledTime: { [Op.lt]: nowTime },
            },
          ],
        },
      ],
    };
    if (zones.length) {
      delete (where as Record<symbol, unknown>)[Op.or];
      (where as Record<symbol, unknown>)[Op.and] = [
        ...(statusFilter !== undefined ? [{ status: statusFilter }] : []),
        this.zoneConditions(hostId, timeZone, zones,
          (zone, generated) => this.localLabelCondition('OVERDUE', zone, nowMoment.unix(), generated)),
      ];
    }

    if (this.toPositiveInteger(filters.assignedUserId)) {
      where.assignedUserId = this.toPositiveInteger(filters.assignedUserId);
    }
    if (typeof filters.search === 'string' && filters.search.trim()) {
      where['$customer.customerName$'] = { [Op.like]: `%${filters.search.trim()}%` };
    }

    const order: unknown[][] = [
      [db.Sequelize.literal('CASE WHEN scheduledTime IS NULL THEN 1 ELSE 0 END'), 'ASC'],
      ['scheduledDate', 'ASC'],
      ['scheduledTime', 'ASC'],
      ['createdAt', 'ASC'],
      ['id', 'ASC'],
    ];
    this.applyCustomerVisibility(user, hostId, where);
    const result = await visitPlanRepository.findAndCount(
      hostId,
      applyUserAccessScope({
        ...where,
        status: { [Op.in]: ['SCHEDULED', 'IN_PROGRESS'] },
        ...(this.isFieldOfficer(user) ? { assignedUserId: user.id } : {}),
      }, this.userAccessScope(user), 'assignedUserId'),
      page,
      limit,
      order,
      true,
      user.apiScope === 'admin'
    );
    const rows = result.rows.map((row) => {
      const { data, settings } = this.visitRow(row, dateTimeSettings, user.apiScope === 'admin');
      data.overdue = true;
      data.hostTimeZone = timeZone;
      const formatted = this.formatVisitResponse(data, settings);
      this.preserveUnixScheduledDate(formatted, data);
      return formatted;
    });
    return {
      visits: rows,
      pagination: {
        total: result.count,
        page,
        limit,
        totalPages: Math.ceil(result.count / limit),
      },
      hostTimeZone: timeZone,
    };
  }

  async customerHistory(user: AuthUser, body: Record<string, unknown>) {
    this.requireAppAccess(user);
    const hostId = user.hostId;
    const customer = await this.resolveCustomer(hostId, body);
    await this.ensureCustomerAccessible(user, customer.id);
    const page = this.toPositiveInteger(body.page) ?? 1;
    const limit = Math.min(this.toPositiveInteger(body.limit) ?? 20, 100);
    const result = await visitPlanRepository.findAndCount(
      hostId,
      applyUserAccessScope({ customerId: customer.id }, this.userAccessScope(user), 'assignedUserId'),
      page,
      limit,
      [['scheduledDate', 'DESC'], ['createdAt', 'DESC']]
    );
    const settings = await this.visitDateTimeSettings(hostId);
    const data = result.rows.map((row) => this.visitRow(row, settings));
    const historyRows = await visitPlanRepository.getHistoryForVisitIds(
      hostId,
      data.map(({ data: plan }) => Number(plan.id))
    );
    const historyByVisit = new Map<number, unknown[]>();
    historyRows.forEach((history: any) => {
      const visitId = Number(history.visitId);
      const entries = historyByVisit.get(visitId) ?? [];
      entries.push(history.toJSON ? history.toJSON() : history);
      historyByVisit.set(visitId, entries);
    });
    for (const { data: plan } of data) {
      plan.history = historyByVisit.get(Number(plan.id)) ?? [];
    }
    return {
      customer: this.formatVisitResponse(customer.toJSON(), settings),
      visits: data.map(({ data: plan, settings: visitSettings }) => this.formatVisitResponse(plan, visitSettings)),
      pagination: {
        total: result.count,
        page,
        limit,
        totalPages: Math.ceil(result.count / limit),
      },
    };
  }

  async details(user: AuthUser, body: Record<string, unknown>) {
    this.requireAppAccess(user);
    const visitId = this.toPositiveInteger(body.visitId);
    if (!visitId) throw createConfiguredError('VALIDATION_ERROR', 'visitId is required', 400);
    const plan = await visitPlanRepository.findById(user.hostId, visitId);
    if (!plan) throw createConfiguredError('NOT_FOUND', 'Visit plan not found', 404);
    if (!this.canAccessVisit(user, plan)) throw createConfiguredError('FORBIDDEN', 'Access denied', 403);
    await this.ensureCustomerAccessible(user, plan.customerId);
    const result = await visitPlanRepository.findAndCount(
      user.hostId,
      applyUserAccessScope({ id: plan.id }, this.userAccessScope(user), 'assignedUserId'),
      1,
      1,
      [['id', 'DESC']]
    );
    const settings = await this.visitDateTimeSettings(user.hostId);
    const row = result.rows[0];
    if (!row && this.userAccessScope(user).allowedUserIds !== null) {
      throw createConfiguredError('NOT_FOUND', 'Visit plan not found', 404);
    }
    const rowData: { data: Record<string, unknown>; settings: HostDateTimeSettings } = row
      ? this.visitRow(row, settings)
      : {
          data: { ...plan.toJSON() },
          settings: await this.settingsForVisit(user.hostId, plan.beatPlanId, settings),
        };
    const { data: visit, settings: visitSettings } = rowData;
    if (!row && plan.beatPlanId != null) visit.timeZone = visitSettings.timeZone;
    const history = await visitPlanRepository.getHistory(user.hostId, visitId);
    let checkInVisit = null;
    if (plan.checkInVisitId) {
      checkInVisit =
        (await visitPlanRepository.findCheckInVisit(
          user.hostId,
          plan.assignedUserId,
          plan.checkInVisitId
        ))?.toJSON() ?? null;
    }
    const response = this.formatVisitResponse(
      {
        visit,
        customer: visit.customer ?? null,
        assignedUser: visit.assignedUser ?? null,
        checkInVisit,
        history: history.map((entry) => entry.toJSON()),
      },
      settings
    );
    response.visit = this.formatVisitResponse(visit, visitSettings);
    response.history = this.formatVisitResponse(history.map((entry) => entry.toJSON()), visitSettings);
    this.preserveUnixScheduledDate(response.visit, visit);
    return response;
  }

  async onExistingVisitCheckIn(
    hostId: number,
    visit: Record<string, unknown>,
    performedBy: number,
    transaction: Transaction
  ): Promise<void> {
    const customerId = this.toPositiveInteger(visit.customerId);
    const visitId = this.toPositiveInteger(visit.id);
    if (!customerId || !visitId) return;
    const assignedUserId = this.toPositiveInteger(visit.userId);
    if (!assignedUserId) return;
    const checkInAt = this.toPositiveInteger(visit.checkInTime);
    if (!checkInAt) return;

    let plan = null;
    const explicitPlanId = this.toPositiveInteger(visit.visitPlanId);
    if (visit.visitPlanId !== undefined && !explicitPlanId) return;
    if (explicitPlanId) {
      plan = await visitPlanRepository.findById(hostId, explicitPlanId, transaction, true);
      if (
        !plan ||
        this.toPositiveInteger(plan.customerId) !== customerId ||
        this.toPositiveInteger(plan.assignedUserId) !== assignedUserId ||
        plan.status !== 'SCHEDULED'
      ) {
        return;
      }
    } else {
      const settings = await getHostDateTimeSettings(hostId);
      const timeZone = moment.tz.zone(settings.timeZone) ? settings.timeZone : 'UTC';
      const zones = await this.beatTimeZones(hostId, transaction);
      const candidates = await visitPlanRepository.findEligibleForCheckIn(
        hostId,
        customerId,
        assignedUserId,
        [
          { timeZone: null, scheduledDate: moment.tz(checkInAt * 1000, timeZone).startOf('day').unix() },
          ...zones.map((zone) => ({
            timeZone: zone,
            scheduledDate: moment.tz(checkInAt * 1000, zone).startOf('day').unix(),
          })),
        ],
        transaction
      );
      if (candidates.length !== 1) return;
      plan = candidates[0];
    }
    if (plan.checkInVisitId !== null && plan.checkInVisitId !== undefined) {
      const linkedVisitId = this.toPositiveInteger(plan.checkInVisitId);
      if (!linkedVisitId || linkedVisitId !== visitId) return;
    }
    const now = Math.floor(Date.now() / 1000);
    await visitPlanRepository.updateVisit(
      plan,
      { status: 'IN_PROGRESS', checkInVisitId: visitId, checkInAt, updatedAt: now },
      transaction
    );
    const existing = await db.VisitPlanHistory.findOne({
      where: { hostId, visitId: plan.id, eventType: 'VISIT_CHECKED_IN', isDeleted: 0 },
      transaction,
    });
    if (!existing) {
      await visitPlanRepository.historyCreate(
        {
          hostId,
          visitId: plan.id,
          customerId,
          eventType: 'VISIT_CHECKED_IN',
          remarks: 'Existing customer check-in linked',
          performedBy,
          eventAt: checkInAt,
          createdAt: now,
          updatedAt: now,
        },
        transaction
      );
    }
  }

  async onExistingVisitCompletion(
    hostId: number,
    visit: Record<string, unknown>,
    performedBy: number,
    transaction: Transaction
  ): Promise<void> {
    const visitId = this.toPositiveInteger(visit.id);
    if (!visitId) return;
    const checkOutTime = this.toPositiveInteger(visit.checkOutTime);
    if (!checkOutTime) return;
    const customerId = this.toPositiveInteger(visit.customerId);
    const assignedUserId = this.toPositiveInteger(visit.userId);
    const explicitPlanId = this.toPositiveInteger(visit.visitPlanId);
    if (visit.visitPlanId !== undefined && !explicitPlanId) return;
    let plan: Awaited<ReturnType<typeof visitPlanRepository.findById>>;
    if (explicitPlanId) {
      if (!customerId || !assignedUserId) return;
      plan = await visitPlanRepository.findById(hostId, explicitPlanId, transaction, true);
      if (
        !plan ||
        this.toPositiveInteger(plan.customerId) !== customerId ||
        this.toPositiveInteger(plan.assignedUserId) !== assignedUserId
      ) {
        return;
      }
    } else {
      plan = await visitPlanRepository.findCheckInLinkedPlan(hostId, visitId, transaction);
    }
    if (!plan || plan.status === 'COMPLETED') return;
    if (plan.status !== 'SCHEDULED' && plan.status !== 'IN_PROGRESS') return;
    if (plan.checkInVisitId !== null && plan.checkInVisitId !== undefined) {
      const linkedVisitId = this.toPositiveInteger(plan.checkInVisitId);
      if (!linkedVisitId || linkedVisitId !== visitId) return;
    }
    const now = Math.floor(Date.now() / 1000);
    await visitPlanRepository.updateVisit(
      plan,
      { status: 'COMPLETED', completedAt: checkOutTime, updatedAt: now },
      transaction
    );
    const existing = await db.VisitPlanHistory.findOne({
      where: { hostId, visitId: plan.id, eventType: 'VISIT_COMPLETED', isDeleted: 0 },
      transaction,
    });
    if (!existing) {
      await visitPlanRepository.historyCreate(
        {
          hostId,
          visitId: plan.id,
          customerId: plan.customerId,
          eventType: 'VISIT_COMPLETED',
          remarks: 'Existing customer visit completion linked',
          performedBy,
          eventAt: checkOutTime,
          createdAt: now,
          updatedAt: now,
        },
        transaction
      );
    }
  }
}

export default new VisitPlanService();
