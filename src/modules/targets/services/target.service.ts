import moment from 'moment-timezone';
import { Op, Transaction, WhereOptions } from 'sequelize';
import { CONFIG } from '../../../config/constants';
import { createConfiguredError } from '../../../shared/utils/error.util';
import { getHostDateTimeSettings } from '../../../shared/utils/host-settings.util';
import { formatDateTimeFieldsBySettings } from '../../../shared/utils/date-time-format.util';
import reportPagination from '../../../shared/utils/report-pagination.util';
import {
  isUserInAccessScope,
  type UserAccessScope,
} from '../../../shared/utils/user-access-scope.util';
import type { HostDateTimeSettings } from '../../../shared/utils/host-settings.util';
import { parseTeamId } from '../../auth/services/team-filter.service';
import targetRepository, { TargetRepository } from '../repositories/target.repository';
import type EmployeeTarget from '../../../models/schemas/EmployeeTarget';
import type { EmployeeTargetAttributes } from '../../../models/schemas/EmployeeTarget';

interface TargetActor {
  hostId: number;
  id: number;
}
type Body = Record<string, unknown>;

function isRecord(value: unknown): value is Body {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const fail = (message: string) =>
  createConfiguredError('INVALID_TARGET_REQUEST', message, 400, 'VALIDATION_ERROR');

function periodValue(
  value: unknown,
  field: string,
  format: string,
  timeZone: string,
  required: boolean
): number | null {
  if (!required && (value === undefined || value === null || value === '')) return null;
  const pattern = format === 'YYYY-MM-DD' ? /^\d{4}-\d{2}-\d{2}$/ : /^\d{4}-\d{2}$/;
  if (typeof value !== 'string' || !pattern.test(value)) throw fail(`${field} must be ${format}`);
  const parsed = moment.tz(value, format, true, timeZone);
  if (!parsed.isValid() || parsed.format(format) !== value) throw fail(`Invalid ${field}`);
  return parsed.startOf('day').unix();
}

function metric(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw fail(`${field} must be a non-negative number`);
  }
  return value;
}

function positiveInteger(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw fail(`${field} must be a positive integer`);
  }
  return value;
}

function storedInteger(value: unknown, field: string): number {
  if (
    (typeof value !== 'number' && typeof value !== 'string') ||
    (typeof value === 'string' && !/^-?\d+$/.test(value)) ||
    !Number.isSafeInteger(Number(value))
  ) {
    throw new Error(`Stored target has invalid ${field}`);
  }
  return Number(value);
}

function storedApplicability(value: unknown): boolean {
  if (value === true || value === 1 || value === '1') return true;
  if (value === false || value === 0 || value === '0') return false;
  throw new Error('Stored target has invalid applicability');
}

type ReportMetricKey = 'totalOrders' | 'orderAmount' | 'totalVisits' | 'newCustomers';

interface ReportMetricValue {
  target: number;
  achieved: number;
  remaining: number;
  achievementPercentage: number;
}

interface ReportEmployee {
  userId: number;
  employeeName: string;
  profileImage: string | null;
}

interface ReportTargetRow {
  id: number;
  start: number;
  end: number | null;
  revisions: ReportRevision[];
  assignments: ReportAssignment[];
}

interface ReportRevision {
  effectiveFrom: number;
  effectiveTo: number | null;
  applicableToAllUsers: boolean;
  totalOrders: number;
  totalOrderAmount: number;
  totalVisits: number;
  totalNewCustomers: number;
}

type ReportTargetMetrics = Pick<
  ReportRevision,
  'totalOrders' | 'totalOrderAmount' | 'totalVisits' | 'totalNewCustomers'
>;

interface ReportAssignment {
  userId: number;
  effectiveFrom: number | null;
  effectiveTo: number | null;
}

interface ResolvedReportTarget {
  revision: ReportRevision;
  users: Set<number> | null;
}

interface ReportSummaryRow {
  userId: number | string;
  reportDate: number | string;
  totalOrders: number | string | null;
  orderAmount: number | string | null;
  totalVisits: number | string | null;
  totalCustomersCreated: number | string | null;
}

const REPORT_METRICS: Array<{
  key: ReportMetricKey;
  label: string;
  unit: 'COUNT' | 'CURRENCY';
  targetField: 'totalOrders' | 'totalOrderAmount' | 'totalVisits' | 'totalNewCustomers';
  summaryField: 'totalOrders' | 'orderAmount' | 'totalVisits' | 'totalCustomersCreated';
}> = [
  {
    key: 'totalOrders',
    label: 'Orders',
    unit: 'COUNT',
    targetField: 'totalOrders',
    summaryField: 'totalOrders',
  },
  {
    key: 'orderAmount',
    label: 'Order Amount',
    unit: 'CURRENCY',
    targetField: 'totalOrderAmount',
    summaryField: 'orderAmount',
  },
  {
    key: 'totalVisits',
    label: 'Visits',
    unit: 'COUNT',
    targetField: 'totalVisits',
    summaryField: 'totalVisits',
  },
  {
    key: 'newCustomers',
    label: 'New Customers',
    unit: 'COUNT',
    targetField: 'totalNewCustomers',
    summaryField: 'totalCustomersCreated',
  },
];

const reportHistoryError = (message: string) =>
  createConfiguredError('TARGET_HISTORY_INTEGRITY', message, 409, 'TARGET_HISTORY_INTEGRITY');

function parseStoredNumber(value: unknown): number {
  return typeof value === 'number'
    ? value
    : typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value)
      ? Number(value)
      : NaN;
}

function reportStoredNumber(value: unknown, field: string): number {
  const number = parseStoredNumber(value);
  if (!Number.isFinite(number)) throw new Error(`Stored target has invalid ${field}`);
  return number;
}

function reportRevisionMetric(value: unknown, field: string): number {
  const number = parseStoredNumber(value);
  if (!Number.isFinite(number) || number < 0)
    throw reportHistoryError(`Target revision has invalid ${field}`);
  return number;
}

function reportPercentage(achieved: number, target: number): number {
  if (target === 0) return 0;
  return Math.round((achieved / target) * 100 * 100) / 100;
}

function reportMetricValue(target: number, achieved: number): ReportMetricValue {
  return {
    target,
    achieved,
    remaining: Math.max(target - achieved, 0),
    achievementPercentage: reportPercentage(achieved, target),
  };
}

function targetData(row: EmployeeTarget, userIds: number[]) {
  const timestamp = (value: unknown, field: string) =>
    value == null ? null : storedInteger(value, field);
  return {
    id: storedInteger(row.id, 'ID'),
    name: row.name,
    targetPeriod: row.targetPeriod,
    timeZone: row.timeZone,
    applicableToAllUsers: storedApplicability(row.applicableToAllUsers),
    startDate: timestamp(row.startDate, 'startDate'),
    endDate: timestamp(row.endDate, 'endDate'),
    startMonth: timestamp(row.startMonth, 'startMonth'),
    endMonth: timestamp(row.endMonth, 'endMonth'),
    totalOrders: row.totalOrders,
    totalOrderAmount: row.totalOrderAmount,
    totalVisits: row.totalVisits,
    totalNewCustomers: row.totalNewCustomers,
    userIds,
    createdAt: timestamp(row.createdAt, 'createdAt'),
    updatedAt: timestamp(row.updatedAt, 'updatedAt'),
  };
}

function formatTargetResponse(
  target: ReturnType<typeof targetData>,
  settings: HostDateTimeSettings
) {
  const { timeZone, ...data } = target;
  if (typeof timeZone !== 'string' || !moment.tz.zone(timeZone)) {
    throw new Error('Stored target has an invalid timezone');
  }
  const period = (
    value: number | null,
    inputFormat: string,
    displayFormat: string
  ): [string, string] => {
    if (value === null) return ['', ''];
    const date = moment.unix(value).tz(timeZone).locale('en');
    if (!date.isValid()) throw new Error('Stored target has an invalid period timestamp');
    return [date.format(inputFormat), date.format(displayFormat)];
  };
  const [startDate, formattedStartDate] = period(data.startDate, 'YYYY-MM-DD', settings.dateFormat);
  const [endDate, formattedEndDate] = period(data.endDate, 'YYYY-MM-DD', settings.dateFormat);
  const [startMonth, formattedStartMonth] = period(data.startMonth, 'YYYY-MM', 'MMM YYYY');
  const [endMonth, formattedEndMonth] = period(data.endMonth, 'YYYY-MM', 'MMM YYYY');
  return {
    ...data,
    startDate,
    endDate,
    startMonth,
    endMonth,
    formattedStartDate,
    formattedEndDate,
    formattedStartMonth,
    formattedEndMonth,
    ...formatDateTimeFieldsBySettings<{
      createdAt: number | string | null;
      updatedAt: number | string | null;
    }>({ createdAt: target.createdAt, updatedAt: target.updatedAt }, settings),
  };
}

export class TargetService {
  constructor(
    private readonly repo: TargetRepository = targetRepository,
    private readonly settings = getHostDateTimeSettings
  ) {}

  async list(actor: TargetActor, body: Body, userAccess: UserAccessScope) {
    if (
      !Number.isSafeInteger(actor.hostId) ||
      actor.hostId <= 0 ||
      !Number.isSafeInteger(actor.id) ||
      actor.id <= 0
    ) {
      throw createConfiguredError(
        'AUTH_REQUIRED',
        'Valid authenticated host and user are required',
        401,
        'AUTH_REQUIRED'
      );
    }
    if (!body || typeof body !== 'object' || Array.isArray(body))
      throw fail('Request body must be an object');
    const page = body.page === undefined ? 1 : positiveInteger(body.page, 'page');
    const limit = body.limit === undefined ? 20 : positiveInteger(body.limit, 'limit');
    if (limit > 100 || !Number.isSafeInteger((page - 1) * limit))
      throw fail('Pagination is out of range; limit must not exceed 100');
    const filters = body.filters === undefined ? {} : body.filters;
    if (!isRecord(filters)) throw fail('filters must be an object');
    const input = filters;
    const targetPeriod = input.targetPeriod;
    if (targetPeriod !== undefined && targetPeriod !== 'DAILY' && targetPeriod !== 'MONTHLY') {
      throw fail('targetPeriod must be DAILY or MONTHLY');
    }
    if (
      input.search !== undefined &&
      (typeof input.search !== 'string' || input.search.length > 100)
    ) {
      throw fail('search must be a string of at most 100 characters');
    }
    const userId = input.userId == null ? undefined : positiveInteger(input.userId, 'userId');
    const ranges = {
      DAILY: {
        start: input.startDate,
        end: input.endDate,
        startField: 'startDate',
        endField: 'endDate',
        format: 'YYYY-MM-DD',
      },
      MONTHLY: {
        start: input.startMonth,
        end: input.endMonth,
        startField: 'startMonth',
        endField: 'endMonth',
        format: 'YYYY-MM',
      },
    } as const;
    for (const range of Object.values(ranges)) {
      const start = periodValue(range.start, range.startField, range.format, 'UTC', false);
      const end = periodValue(range.end, range.endField, range.format, 'UTC', false);
      if (start !== null && end !== null && end < start)
        throw fail('End of period must not precede start');
    }
    const periods: Array<'DAILY' | 'MONTHLY'> =
      targetPeriod === 'DAILY'
        ? ['DAILY']
        : targetPeriod === 'MONTHLY'
          ? ['MONTHLY']
          : ['DAILY', 'MONTHLY'];
    const hasRange = (range: typeof ranges.DAILY | typeof ranges.MONTHLY) =>
      (range.start !== undefined && range.start !== null && range.start !== '') ||
      (range.end !== undefined && range.end !== null && range.end !== '');

    if (
      userAccess.allowedUserIds?.length === 0 ||
      (userId !== undefined && !isUserInAccessScope(userAccess, userId))
    ) {
      return { targets: [], pagination: { page, limit, total: 0, totalPages: 0 } };
    }

    const result = await this.repo.readTransaction(async (transaction) => {
      const asOf = Math.floor(Date.now() / 1000);
      const filteredPeriods = periods.filter((period) => hasRange(ranges[period]));
      const timeZones = filteredPeriods.length
        ? await this.repo.findTimeZones(actor.hostId, filteredPeriods, transaction)
        : [];
      const branches: WhereOptions<EmployeeTargetAttributes>[] = [];
      for (const period of periods) {
        const range = ranges[period];
        if (!hasRange(range)) {
          branches.push({ targetPeriod: period });
          continue;
        }
        for (const row of timeZones) {
          const timeZone = row.timeZone;
          if (typeof timeZone !== 'string' || !moment.tz.zone(timeZone)) {
            throw new Error('Stored target has an invalid timezone');
          }
          const start = periodValue(range.start, range.startField, range.format, timeZone, false);
          const end = periodValue(range.end, range.endField, range.format, timeZone, false);
          branches.push({
            targetPeriod: period,
            timeZone,
            ...(end === null ? {} : { [range.startField]: { [Op.lte]: end } }),
            ...(start === null
              ? {}
              : {
                  [Op.or]: [{ [range.endField]: null }, { [range.endField]: { [Op.gte]: start } }],
                }),
          });
        }
      }
      const search = typeof input.search === 'string' ? input.search.trim() : '';
      const where: WhereOptions<EmployeeTargetAttributes> = {
        [Op.or]: branches,
        ...(search ? { name: { [Op.like]: `%${search.replace(/[\\%_]/g, '\\$&')}%` } } : {}),
      };
      const { rows, count } = await this.repo.listTargets(
        actor.hostId,
        where,
        page,
        limit,
        userId,
        asOf,
        userAccess,
        transaction
      );
      const explicitIds = rows
        .filter((row) => !storedApplicability(row.applicableToAllUsers))
        .map((row) => storedInteger(row.id, 'ID'));
      const assignments = explicitIds.length
        ? await this.repo.listAssignments(actor.hostId, explicitIds, asOf, userAccess, transaction)
        : [];
      const usersByTarget = new Map<number, number[]>();
      for (const assignment of assignments) {
        const targetId = storedInteger(assignment.targetId, 'assignment target ID');
        const users = usersByTarget.get(targetId) ?? [];
        users.push(storedInteger(assignment.userId, 'assignment user ID'));
        usersByTarget.set(targetId, users);
      }
      return {
        targets: rows.map((row) => {
          const id = storedInteger(row.id, 'ID');
          const all = storedApplicability(row.applicableToAllUsers);
          return targetData(row, all ? [] : (usersByTarget.get(id) ?? []));
        }),
        pagination: { page, limit, total: count, totalPages: Math.ceil(count / limit) },
      };
    });
    if (!result.targets.length) return result;
    const dateTimeSettings = await this.settings(actor.hostId);
    return {
      ...result,
      targets: result.targets.map((target) => formatTargetResponse(target, dateTimeSettings)),
    };
  }

  async detail(actor: TargetActor, body: Body) {
    if (
      !Number.isSafeInteger(actor.hostId) ||
      actor.hostId <= 0 ||
      !Number.isSafeInteger(actor.id) ||
      actor.id <= 0
    ) {
      throw createConfiguredError(
        'AUTH_REQUIRED',
        'Valid authenticated host and user are required',
        401,
        'AUTH_REQUIRED'
      );
    }
    if (!isRecord(body)) throw fail('Request body must be an object');
    const targetId = positiveInteger(body.targetId, 'targetId');
    const result = await this.repo.readTransaction(async (transaction) => {
      const asOf = Math.floor(Date.now() / 1000);
      const target = await this.repo.findTarget(actor.hostId, targetId, transaction);
      if (!target)
        throw createConfiguredError(
          'TARGET_NOT_FOUND',
          'Target not found',
          404,
          'TARGET_NOT_FOUND'
        );
      const allUsers = storedApplicability(target.applicableToAllUsers);
      const rows = await this.repo.listTargetUsers(
        actor.hostId,
        targetId,
        allUsers,
        asOf,
        transaction
      );
      const users = rows.map((row) => ({
        userId: storedInteger(row.userId, 'user ID'),
        name: row.name,
      }));
      const userIds = allUsers ? [] : users.map((user) => user.userId).sort((a, b) => a - b);
      return { target: targetData(target, userIds), users };
    });
    const dateTimeSettings = await this.settings(actor.hostId);
    return {
      target: { ...formatTargetResponse(result.target, dateTimeSettings), users: result.users },
    };
  }

  async delete(actor: TargetActor, body: Body) {
    if (
      !Number.isSafeInteger(actor.hostId) ||
      actor.hostId <= 0 ||
      !Number.isSafeInteger(actor.id) ||
      actor.id <= 0
    ) {
      throw createConfiguredError(
        'AUTH_REQUIRED',
        'Valid authenticated host and user are required',
        401,
        'AUTH_REQUIRED'
      );
    }
    if (!isRecord(body)) throw fail('Request body must be an object');
    const targetId = positiveInteger(body.targetId, 'targetId');
    const [affected] = await this.repo.deleteTarget(
      actor.hostId,
      targetId,
      Math.floor(Date.now() / 1000)
    );
    if (!affected)
      throw createConfiguredError('TARGET_NOT_FOUND', 'Target not found', 404, 'TARGET_NOT_FOUND');
    return { targetId };
  }

  async create(actor: TargetActor, body: Body) {
    if (
      !Number.isSafeInteger(actor.hostId) ||
      actor.hostId <= 0 ||
      !Number.isSafeInteger(actor.id) ||
      actor.id <= 0
    ) {
      throw createConfiguredError(
        'AUTH_REQUIRED',
        'Valid authenticated host and user are required',
        401,
        'AUTH_REQUIRED'
      );
    }
    if (!body || typeof body !== 'object' || Array.isArray(body))
      throw fail('Request body must be an object');
    if (
      typeof body.name !== 'string' ||
      !body.name.trim() ||
      Array.from(body.name.trim()).length > 150
    ) {
      throw fail('name must contain 1 to 150 characters');
    }
    if (body.targetPeriod !== 'DAILY' && body.targetPeriod !== 'MONTHLY') {
      throw fail('targetPeriod must be DAILY or MONTHLY');
    }
    if (typeof body.applicableToAllUsers !== 'boolean')
      throw fail('applicableToAllUsers must be a boolean');
    let userIds: number[] = [];
    if (!body.applicableToAllUsers) {
      if (
        !Array.isArray(body.userIds) ||
        body.userIds.length === 0 ||
        body.userIds.some((id) => typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0)
      ) {
        throw fail('Employee is required.');
      }
      userIds = [...new Set<number>(body.userIds)].sort((a, b) => a - b);
    }
    const totals = {
      totalOrders: metric(body.totalOrders, 'totalOrders'),
      totalOrderAmount: metric(body.totalOrderAmount, 'totalOrderAmount'),
      totalVisits: metric(body.totalVisits, 'totalVisits'),
      totalNewCustomers: metric(body.totalNewCustomers, 'totalNewCustomers'),
    };
    const timeZone = (await this.settings(actor.hostId)).timeZone;
    if (!moment.tz.zone(timeZone)) {
      throw createConfiguredError(
        'INVALID_TIME_ZONE',
        'Host timezone is invalid',
        500,
        'INVALID_TIME_ZONE'
      );
    }
    const daily = body.targetPeriod === 'DAILY';
    const start = periodValue(
      daily ? body.startDate : body.startMonth,
      daily ? 'startDate' : 'startMonth',
      daily ? 'YYYY-MM-DD' : 'YYYY-MM',
      timeZone,
      true
    );
    const end = periodValue(
      daily ? body.endDate : body.endMonth,
      daily ? 'endDate' : 'endMonth',
      daily ? 'YYYY-MM-DD' : 'YYYY-MM',
      timeZone,
      false
    );
    if (start === null || (end !== null && end < start))
      throw fail('End of period must not precede start');
    const now = Math.floor(Date.now() / 1000);
    const data: Omit<EmployeeTargetAttributes, 'id' | 'isDeleted' | 'deletedAt'> = {
      hostId: actor.hostId,
      name: body.name.trim(),
      targetPeriod: body.targetPeriod,
      applicableToAllUsers: body.applicableToAllUsers,
      startDate: daily ? start : null,
      endDate: daily ? end : null,
      startMonth: daily ? null : start,
      endMonth: daily ? null : end,
      timeZone,
      ...totals,
      createdByUserId: actor.id,
      createdAt: now,
      updatedAt: now,
    };

    return this.repo.transaction(async (transaction) => {
      if (userIds.length) {
        const users = await this.repo.findUsers(actor.hostId, userIds, transaction);
        if (users.length !== userIds.length)
          throw fail('One or more users are unavailable in this host');
      }
      const target = await this.repo.createTarget(data, transaction);
      const targetId = Number(target.id);
      if (!Number.isSafeInteger(targetId) || targetId <= 0) {
        throw new Error('Stored target has an invalid ID');
      }
      await this.repo.createRevision(
        {
          hostId: actor.hostId,
          targetId,
          effectiveFrom: start,
          effectiveTo: null,
          applicableToAllUsers: data.applicableToAllUsers,
          ...totals,
          createdBy: actor.id,
          createdAt: now,
          updatedAt: now,
        },
        transaction
      );
      if (userIds.length)
        await this.repo.createAssignments(
          actor.hostId,
          targetId,
          userIds,
          start,
          null,
          now,
          transaction
        );
      return {
        target: { ...target.toJSON(), applicableToAllUsers: body.applicableToAllUsers, userIds },
      };
    });
  }

  async update(actor: TargetActor, body: Body) {
    if (
      !Number.isSafeInteger(actor.hostId) ||
      actor.hostId <= 0 ||
      !Number.isSafeInteger(actor.id) ||
      actor.id <= 0
    ) {
      throw createConfiguredError(
        'AUTH_REQUIRED',
        'Valid authenticated host and user are required',
        401,
        'AUTH_REQUIRED'
      );
    }
    if (!isRecord(body)) throw fail('Request body must be an object');
    const allowed = new Set([
      'targetId',
      'name',
      'totalOrders',
      'totalOrderAmount',
      'totalVisits',
      'totalNewCustomers',
      'applicableToAllUsers',
      'userIds',
      'startDate',
      'endDate',
      'startMonth',
      'endMonth',
    ]);
    if (Object.keys(body).some((key) => !allowed.has(key)))
      throw fail('Request contains unsupported fields');
    const targetId = positiveInteger(body.targetId, 'targetId');
    if (
      body.name !== undefined &&
      (typeof body.name !== 'string' ||
        !body.name.trim() ||
        Array.from(body.name.trim()).length > 150)
    ) {
      throw fail('name must contain 1 to 150 characters');
    }
    if (body.applicableToAllUsers !== undefined && typeof body.applicableToAllUsers !== 'boolean') {
      throw fail('applicableToAllUsers must be a boolean');
    }
    let requestedUsers: number[] | undefined;
    if (body.userIds !== undefined) {
      if (
        !Array.isArray(body.userIds) ||
        body.userIds.some((id) => typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0)
      ) {
        throw fail('userIds must contain valid user IDs');
      }
      requestedUsers = [...new Set<number>(body.userIds)].sort((a, b) => a - b);
    }
    const metricKeys = [
      'totalOrders',
      'totalOrderAmount',
      'totalVisits',
      'totalNewCustomers',
    ] as const;
    const requestedMetrics: Partial<Pick<EmployeeTargetAttributes, (typeof metricKeys)[number]>> =
      {};
    for (const key of metricKeys) {
      if (body[key] !== undefined) requestedMetrics[key] = metric(body[key], key);
    }
    const conflict = (message: string) =>
      createConfiguredError('TARGET_HISTORY_CONFLICT', message, 409, 'TARGET_HISTORY_CONFLICT');

    return this.repo.transaction(async (transaction) => {
      const target = await this.repo.lockHistoryTarget(actor.hostId, targetId, transaction);
      const now = Math.floor(Date.now() / 1000);
      if (!moment.tz.zone(target.timeZone))
        throw new Error('Stored target has an invalid timezone');
      if (target.targetPeriod !== 'DAILY' && target.targetPeriod !== 'MONTHLY') {
        throw new Error('Stored target has an invalid period');
      }
      const daily = target.targetPeriod === 'DAILY';
      const unit = daily ? 'day' : 'month';
      const start = storedInteger(daily ? target.startDate : target.startMonth, 'start');
      const endValue = daily ? target.endDate : target.endMonth;
      const end = endValue === null ? null : storedInteger(endValue, 'end');
      const boundary = (value: number) =>
        moment.unix(value).tz(target.timeZone).startOf(unit).unix();
      if (boundary(start) !== start || (end !== null && (boundary(end) !== end || end < start))) {
        throw conflict('Target has invalid calendar boundaries');
      }
      const today = moment.unix(now).tz(target.timeZone).startOf(unit).unix();
      if (end !== null && today > end) throw conflict('Completed targets cannot be updated');
      const future = today < start;
      const startField = daily ? 'startDate' : 'startMonth';
      const endField = daily ? 'endDate' : 'endMonth';
      const otherPeriodFields = daily ? ['startMonth', 'endMonth'] : ['startDate', 'endDate'];
      if (
        otherPeriodFields.some(
          (field) => body[field] !== undefined && body[field] !== null && body[field] !== ''
        )
      ) {
        throw fail('Date fields must match the target period');
      }
      const nextStart =
        body[startField] === undefined
          ? start
          : periodValue(
              body[startField],
              startField,
              daily ? 'YYYY-MM-DD' : 'YYYY-MM',
              target.timeZone,
              true
            );
      const nextEnd =
        body[endField] === undefined
          ? end
          : periodValue(
              body[endField],
              endField,
              daily ? 'YYYY-MM-DD' : 'YYYY-MM',
              target.timeZone,
              false
            );
      if (nextStart === null) throw fail('Start of period is required');
      const startChanged = nextStart !== start;
      const endChanged = nextEnd !== end;
      if (startChanged && (!future || nextStart < today)) {
        throw conflict(
          'Start can only be changed to the current or a future period before the target starts'
        );
      }
      if (nextEnd !== null && nextEnd < today)
        throw conflict('End cannot be before the current period');
      if (nextEnd !== null && nextEnd < nextStart)
        throw fail('End of period must not precede start');
      const effectiveFrom = future
        ? nextStart
        : daily
          ? today
          : moment.unix(today).tz(target.timeZone).add(1, 'month').startOf('month').unix();
      const revisions = await this.repo.findHistoryRevisions(actor.hostId, targetId, transaction);
      if (!revisions.length) throw conflict('Target revision history is missing');
      let expectedStart = start;
      for (let i = 0; i < revisions.length; i++) {
        const revision = revisions[i];
        const from = storedInteger(revision.effectiveFrom, 'revision start');
        const to =
          revision.effectiveTo === null
            ? null
            : storedInteger(revision.effectiveTo, 'revision end');
        if (
          from !== expectedStart ||
          boundary(from) !== from ||
          (to !== null && (to <= from || boundary(to) !== to)) ||
          (to === null && i !== revisions.length - 1) ||
          (to !== null && i === revisions.length - 1)
        ) {
          throw conflict('Target revision history has gaps, overlaps, or invalid periods');
        }
        if (to !== null) expectedStart = to;
      }
      const current = revisions[revisions.length - 1];
      const currentFrom = storedInteger(current.effectiveFrom, 'revision start');
      if (!startChanged && currentFrom > effectiveFrom)
        throw conflict('Target has a later scheduled revision');
      const currentAll = storedApplicability(current.applicableToAllUsers);
      const nextAll =
        typeof body.applicableToAllUsers === 'boolean' ? body.applicableToAllUsers : currentAll;
      if (nextAll && requestedUsers?.length)
        throw fail('userIds must be empty for an all-user target');
      if (!nextAll && currentAll && !requestedUsers?.length) {
        throw fail('userIds must contain at least one valid user ID when selecting users');
      }
      if (!nextAll && requestedUsers && !requestedUsers.length)
        throw fail('userIds must contain at least one valid user ID');
      const totals = {
        totalOrders:
          requestedMetrics.totalOrders ?? reportStoredNumber(current.totalOrders, 'totalOrders'),
        totalOrderAmount:
          requestedMetrics.totalOrderAmount ??
          reportStoredNumber(current.totalOrderAmount, 'totalOrderAmount'),
        totalVisits:
          requestedMetrics.totalVisits ?? reportStoredNumber(current.totalVisits, 'totalVisits'),
        totalNewCustomers:
          requestedMetrics.totalNewCustomers ??
          reportStoredNumber(current.totalNewCustomers, 'totalNewCustomers'),
      };
      const revisionChanged =
        currentAll !== nextAll ||
        metricKeys.some((key) => totals[key] !== reportStoredNumber(current[key], key));
      const name = typeof body.name === 'string' ? body.name.trim() : target.name;
      const assignmentsRequested =
        currentAll !== nextAll || (!nextAll && requestedUsers !== undefined);
      if (
        (revisionChanged || assignmentsRequested) &&
        (storedApplicability(target.applicableToAllUsers) !== currentAll ||
          metricKeys.some(
            (key) => reportStoredNumber(target[key], key) !== reportStoredNumber(current[key], key)
          ))
      ) {
        throw conflict(
          'Target and latest revision disagree; reconcile them before updating history'
        );
      }
      if (requestedUsers?.length) {
        const users = await this.repo.findUsers(actor.hostId, requestedUsers, transaction);
        if (users.length !== requestedUsers.length)
          throw fail('One or more users are unavailable in this host');
      }

      let removed: Awaited<ReturnType<TargetRepository['findHistoryAssignments']>> = [];
      let additions: number[] = [];
      const endedAtBoundary = new Set<number>();
      const historyAssignments =
        assignmentsRequested || startChanged || (endChanged && nextEnd !== null)
          ? await this.repo.findHistoryAssignments(actor.hostId, targetId, transaction)
          : [];
      if (startChanged) {
        if (
          revisions.length !== 1 ||
          currentFrom !== start ||
          current.effectiveTo !== null ||
          historyAssignments.some(
            (row) =>
              row.effectiveFrom == null ||
              storedInteger(row.effectiveFrom, 'assignment start') !== start ||
              row.effectiveTo != null
          )
        ) {
          throw conflict('Upcoming target history must be reconciled before changing its start');
        }
        const users = historyAssignments.map((row) =>
          storedInteger(row.userId, 'assignment user ID')
        );
        if (
          (currentAll && users.length > 0) ||
          (!currentAll && users.length === 0) ||
          new Set(users).size !== users.length
        ) {
          throw conflict(
            'Upcoming target assignments must be reconciled before changing its start'
          );
        }
      }
      if (
        endChanged &&
        nextEnd !== null &&
        (revisions.some(
          (row) =>
            (startChanged ? nextStart : storedInteger(row.effectiveFrom, 'revision start')) >
              nextEnd ||
            (row.effectiveTo !== null && storedInteger(row.effectiveTo, 'revision end') > nextEnd)
        ) ||
          historyAssignments.some(
            (row) =>
              (row.effectiveFrom != null &&
                (startChanged ? nextStart : storedInteger(row.effectiveFrom, 'assignment start')) >
                  nextEnd) ||
              (row.effectiveTo != null &&
                storedInteger(row.effectiveTo, 'assignment end') > nextEnd)
          ))
      ) {
        throw conflict('Scheduled history extends beyond the requested end');
      }
      if (assignmentsRequested) {
        const assignments = startChanged
          ? historyAssignments.map((row) => {
              row.effectiveFrom = nextStart;
              return row;
            })
          : historyAssignments;
        const hasUnknownStarts = assignments.some((row) => row.effectiveFrom == null);
        if (hasUnknownStarts && currentAll !== nextAll) {
          throw conflict('Assignment history has unknown start dates and must be reconciled');
        }
        const active = new Map<number, (typeof assignments)[number]>();
        for (const row of assignments) {
          const from =
            row.effectiveFrom == null ? null : storedInteger(row.effectiveFrom, 'assignment start');
          const to =
            row.effectiveTo == null ? null : storedInteger(row.effectiveTo, 'assignment end');
          if (from === null && to !== null) {
            throw conflict('Assignment history has unknown start dates and must be reconciled');
          }
          if (from !== null && to !== null && to <= from)
            throw conflict('Assignment history has an invalid period');
          if (from !== null && from > effectiveFrom)
            throw conflict('Assignment history has a later scheduled period');
          if (to === effectiveFrom)
            endedAtBoundary.add(storedInteger(row.userId, 'assignment user ID'));
          // Open legacy rows participate only in detecting unchanged selections, not resolving historical dates.
          if ((from === null || from <= effectiveFrom) && (to === null || to > effectiveFrom)) {
            const userId = storedInteger(row.userId, 'assignment user ID');
            if (active.has(userId))
              throw conflict('Assignment history contains overlapping periods');
            active.set(userId, row);
          }
        }
        if (currentAll && active.size)
          throw conflict('All-user target has active individual assignments');
        const wanted = new Set(nextAll ? [] : (requestedUsers ?? [...active.keys()]));
        removed = [...active.entries()].filter(([id]) => !wanted.has(id)).map(([, row]) => row);
        additions = [...wanted].filter((id) => !active.has(id)).sort((a, b) => a - b);
        if (hasUnknownStarts && (removed.length > 0 || additions.length > 0)) {
          throw conflict('Assignment history has unknown start dates and must be reconciled');
        }
      }
      const assignmentChanged = removed.length > 0 || additions.length > 0;
      if ((revisionChanged || assignmentChanged) && nextEnd !== null && effectiveFrom > nextEnd) {
        throw conflict('Changes would take effect after the target has ended');
      }
      if (!daily && effectiveFrom <= now) {
        if (
          removed.some(
            (row) => storedInteger(row.effectiveFrom, 'assignment start') === effectiveFrom
          ) ||
          additions.some((userId) => endedAtBoundary.has(userId))
        ) {
          throw conflict('An assignment change for this effective boundary is already effective');
        }
      }

      if (startChanged) {
        await this.repo.updateRevision(
          actor.hostId,
          targetId,
          storedInteger(current.id, 'revision ID'),
          {
            effectiveFrom: nextStart,
            ...(revisionChanged ? { ...totals, applicableToAllUsers: nextAll } : {}),
            updatedAt: now,
          },
          transaction
        );
        if (historyAssignments.length) {
          await this.repo.updateAssignments(
            actor.hostId,
            targetId,
            historyAssignments.map((row) => storedInteger(row.id, 'assignment ID')),
            { effectiveFrom: nextStart, updatedAt: now },
            transaction
          );
        }
      } else if (revisionChanged) {
        const previous = revisions[revisions.length - 2];
        const undoScheduledRevision =
          currentFrom === effectiveFrom &&
          effectiveFrom > now &&
          previous &&
          storedApplicability(previous.applicableToAllUsers) === nextAll &&
          metricKeys.every((key) => totals[key] === reportStoredNumber(previous[key], key));
        if (undoScheduledRevision) {
          await this.repo.updateRevision(
            actor.hostId,
            targetId,
            storedInteger(current.id, 'revision ID'),
            {
              isDeleted: 1,
              deletedAt: now,
              updatedAt: now,
            },
            transaction
          );
          await this.repo.updateRevision(
            actor.hostId,
            targetId,
            storedInteger(previous.id, 'revision ID'),
            {
              effectiveTo: null,
              updatedAt: now,
            },
            transaction
          );
        } else if (currentFrom === effectiveFrom) {
          await this.repo.updateRevision(
            actor.hostId,
            targetId,
            storedInteger(current.id, 'revision ID'),
            {
              ...totals,
              applicableToAllUsers: nextAll,
              updatedAt: now,
            },
            transaction
          );
        } else {
          await this.repo.updateRevision(
            actor.hostId,
            targetId,
            storedInteger(current.id, 'revision ID'),
            {
              effectiveTo: effectiveFrom,
              updatedAt: now,
            },
            transaction
          );
          await this.repo.createRevision(
            {
              hostId: actor.hostId,
              targetId,
              effectiveFrom,
              effectiveTo: null,
              applicableToAllUsers: nextAll,
              ...totals,
              createdBy: actor.id,
              createdAt: now,
              updatedAt: now,
            },
            transaction
          );
        }
      }
      const ending: number[] = [];
      const cancelling: number[] = [];
      for (const row of removed) {
        const ids =
          storedInteger(row.effectiveFrom, 'assignment start') === effectiveFrom
            ? cancelling
            : ending;
        ids.push(storedInteger(row.id, 'assignment ID'));
      }
      if (ending.length)
        await this.repo.updateAssignments(
          actor.hostId,
          targetId,
          ending,
          { effectiveTo: effectiveFrom, updatedAt: now },
          transaction
        );
      if (cancelling.length)
        await this.repo.updateAssignments(
          actor.hostId,
          targetId,
          cancelling,
          { isDeleted: 1, deletedAt: now, updatedAt: now },
          transaction
        );
      if (additions.length) {
        await this.repo.createAssignments(
          actor.hostId,
          targetId,
          additions,
          effectiveFrom,
          null,
          now,
          transaction
        );
      }
      const updated =
        revisionChanged || assignmentChanged || startChanged || endChanged || name !== target.name;
      if (
        updated &&
        (revisionChanged ||
          startChanged ||
          endChanged ||
          name !== target.name ||
          Number(target.updatedAt) !== now)
      ) {
        await this.repo.updateTarget(
          actor.hostId,
          targetId,
          {
            ...(name !== target.name ? { name } : {}),
            ...(revisionChanged ? { ...totals, applicableToAllUsers: nextAll } : {}),
            ...(startChanged ? { [startField]: nextStart } : {}),
            ...(endChanged ? { [endField]: nextEnd } : {}),
            updatedAt: now,
          },
          transaction
        );
      }
      return { targetId, effectiveFrom, updated };
    });
  }

  private validateReportActor(actor: TargetActor): void {
    if (
      !Number.isSafeInteger(actor.hostId) ||
      actor.hostId <= 0 ||
      !Number.isSafeInteger(actor.id) ||
      actor.id <= 0
    ) {
      throw createConfiguredError(
        'AUTH_REQUIRED',
        'Valid authenticated host and user are required',
        401,
        'AUTH_REQUIRED'
      );
    }
  }

  private validateReportFilters(body: Body): Body {
    if (!isRecord(body)) throw fail('Request body must be an object');
    if (!isRecord(body.filters)) throw fail('filters must be an object');
    return body.filters;
  }

  private appHistoryBody(actor: TargetActor, body: Body, period: 'DAILY' | 'MONTHLY'): Body {
    this.validateReportActor(actor);
    if (!isRecord(body)) throw fail('Request body must be an object');
    const filters = body.filters === undefined ? {} : this.validateReportFilters(body);
    const currentPeriod = moment.tz(CONFIG.REPORTING.TIMEZONE).format(
      period === 'DAILY' ? 'YYYY-MM-DD' : 'YYYY-MM'
    );
    const startField = period === 'DAILY' ? 'startDate' : 'startMonth';
    const endField = period === 'DAILY' ? 'endDate' : 'endMonth';
    return {
      ...body,
      filters: {
        ...filters,
        userId: actor.id,
        [startField]: filters[startField] === undefined ? currentPeriod : filters[startField],
        [endField]: filters[endField] === undefined ? currentPeriod : filters[endField],
      },
    };
  }

  private reportPagination(body: Body) {
    const paginationValue = (value: unknown, field: string): number | string | null | undefined => {
      if (value === undefined || value === null) return undefined;
      if (typeof value === 'number' || typeof value === 'string') return value;
      throw fail(`${field} must be a number`);
    };
    const pagination = reportPagination.normalizePagination({
      page: paginationValue(body.page, 'page'),
      limit: paginationValue(body.limit, 'limit'),
    });
    if (!Number.isSafeInteger(pagination.page) || !Number.isSafeInteger(pagination.offset)) {
      throw fail('Pagination is out of range');
    }
    return pagination;
  }

  private positiveReportId(value: unknown, field: string): number {
    return positiveInteger(value, field);
  }

  private reportUserIds(value: unknown): number[] | undefined {
    if (value === undefined || value === null) return undefined;
    const values = Array.isArray(value) ? value : [value];
    if (
      values.length === 0 ||
      values.some((id) => typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0)
    ) {
      throw fail(
        'userId must be a positive employee ID or a non-empty array of positive employee IDs'
      );
    }
    return [...new Set<number>(values)].sort((a, b) => a - b);
  }

  private async validateReportTeam(
    hostId: number,
    teamId: number | undefined,
    transaction: Transaction
  ): Promise<void> {
    if (teamId === undefined) return;
    const team = await this.repo.findReportTeam(hostId, teamId, transaction);
    if (!team)
      throw createConfiguredError('TEAM_NOT_FOUND', 'Team not found', 404, 'TEAM_NOT_FOUND');
  }

  private normalizeReportEmployees(
    rows: Array<{ id: number | string; name?: string | null; profileImageUrl?: string | null }>
  ): ReportEmployee[] {
    return rows.map((row) => ({
      userId: storedInteger(row.id, 'user ID'),
      employeeName: typeof row.name === 'string' && row.name.trim() ? row.name : '',
      profileImage: typeof row.profileImageUrl === 'string' ? row.profileImageUrl : null,
    }));
  }

  private async loadReportHistory(
    actor: TargetActor,
    period: 'DAILY' | 'MONTHLY',
    start: number,
    end: number,
    transaction: Transaction,
    createdByUserId: number | null = actor.id
  ): Promise<ReportTargetRow[]> {
    const rows = await this.repo.findReportTargets(actor.hostId, createdByUserId, period, start, end, transaction);
    const targets = rows
      .map((row) => {
        const startValue = period === 'DAILY' ? row.startDate : row.startMonth;
        const endValue = period === 'DAILY' ? row.endDate : row.endMonth;
        if (startValue == null) throw reportHistoryError('Target has a missing period start');
        const target: ReportTargetRow = {
          id: storedInteger(row.id, 'ID'),
          start: storedInteger(startValue, 'start'),
          end: endValue == null ? null : storedInteger(endValue, 'end'),
          revisions: [],
          assignments: [],
        };
        if (target.end !== null && target.end < target.start)
          throw reportHistoryError('Target has an invalid period');
        return target;
      })
      .sort((a, b) => b.start - a.start || b.id - a.id);
    if (!targets.length) return targets;
    const byId = new Map(targets.map((target) => [target.id, target]));
    const ids = targets.map((target) => target.id);
    const [revisions, assignments] = await Promise.all([
      this.repo.findReportRevisions(actor.hostId, ids, start, end, transaction),
      this.repo.findReportAssignments(actor.hostId, ids, start, end, transaction),
    ]);
    for (const row of revisions) {
      const target = byId.get(storedInteger(row.targetId, 'revision target ID'));
      if (!target) throw reportHistoryError('Revision references an unexpected target');
      const value: unknown = row.applicableToAllUsers;
      if (
        value !== true &&
        value !== false &&
        value !== 0 &&
        value !== 1 &&
        value !== '0' &&
        value !== '1'
      ) {
        throw reportHistoryError('Target revision has missing or invalid applicability');
      }
      const revision: ReportRevision = {
        effectiveFrom: storedInteger(row.effectiveFrom, 'revision start'),
        effectiveTo:
          row.effectiveTo == null ? null : storedInteger(row.effectiveTo, 'revision end'),
        applicableToAllUsers: storedApplicability(value),
        totalOrders: reportRevisionMetric(row.totalOrders, 'totalOrders'),
        totalOrderAmount: reportRevisionMetric(row.totalOrderAmount, 'totalOrderAmount'),
        totalVisits: reportRevisionMetric(row.totalVisits, 'totalVisits'),
        totalNewCustomers: reportRevisionMetric(row.totalNewCustomers, 'totalNewCustomers'),
      };
      if (revision.effectiveTo !== null && revision.effectiveTo <= revision.effectiveFrom) {
        throw reportHistoryError('Target revision has an invalid period');
      }
      target.revisions.push(revision);
    }
    for (const row of assignments) {
      const target = byId.get(storedInteger(row.targetId, 'assignment target ID'));
      if (!target) throw reportHistoryError('Assignment references an unexpected target');
      const assignment: ReportAssignment = {
        userId: storedInteger(row.userId, 'assignment user ID'),
        effectiveFrom:
          row.effectiveFrom == null ? null : storedInteger(row.effectiveFrom, 'assignment start'),
        effectiveTo:
          row.effectiveTo == null ? null : storedInteger(row.effectiveTo, 'assignment end'),
      };
      if (
        assignment.effectiveFrom !== null &&
        assignment.effectiveTo !== null &&
        assignment.effectiveTo <= assignment.effectiveFrom
      ) {
        throw reportHistoryError('Target assignment has an invalid period');
      }
      target.assignments.push(assignment);
    }
    return targets;
  }

  private resolveReportPeriod(
    targets: ReportTargetRow[],
    boundary: number
  ): ResolvedReportTarget[] {
    const resolved: ResolvedReportTarget[] = [];
    for (const target of targets) {
      if (boundary < target.start || (target.end !== null && boundary > target.end)) continue;
      const revisions = target.revisions.filter(
        (row) =>
          row.effectiveFrom <= boundary && (row.effectiveTo === null || row.effectiveTo > boundary)
      );
      if (revisions.length !== 1) {
        throw reportHistoryError(
          `Target ${target.id} has missing or overlapping revisions for the reporting period`
        );
      }
      const revision = revisions[0];
      let users: Set<number> | null = null;
      if (!revision.applicableToAllUsers) {
        users = new Set<number>();
        for (const row of target.assignments) {
          if (row.effectiveTo !== null && row.effectiveTo <= boundary) continue;
          if (row.effectiveFrom === null) {
            throw reportHistoryError(
              `Target ${target.id} has assignment history with an unknown start`
            );
          }
          if (row.effectiveFrom > boundary) continue;
          if (users.has(row.userId))
            throw reportHistoryError(`Target ${target.id} has overlapping assignments`);
          users.add(row.userId);
        }
        if (!users.size)
          throw reportHistoryError(
            `Target ${target.id} has missing assignment history for the reporting period`
          );
      }
      resolved.push({ revision, users });
    }
    return resolved;
  }

  private numberValue(value: unknown): number {
    if (value == null) return 0;
    const result = Number(value);
    if (!Number.isFinite(result)) throw new Error('Stored summary has invalid metric value');
    return result;
  }

  private summaryMap(rows: ReportSummaryRow[]): Map<string, number[]> {
    const map = new Map<string, number[]>();
    for (const row of rows) {
      const key = `${Number(row.userId)}:${Number(row.reportDate)}`;
      map.set(key, [
        this.numberValue(row.totalOrders),
        this.numberValue(row.orderAmount),
        this.numberValue(row.totalVisits),
        this.numberValue(row.totalCustomersCreated),
      ]);
    }
    return map;
  }

  private monthlySummaryMap(rows: ReportSummaryRow[]): Map<string, number[]> {
    const map = new Map<string, number[]>();
    for (const row of rows) {
      const month = moment
        .unix(storedInteger(row.reportDate, 'summary date'))
        .tz(CONFIG.REPORTING.TIMEZONE)
        .format('YYYY-MM');
      const key = `${storedInteger(row.userId, 'summary user ID')}:${month}`;
      const totals = map.get(key) ?? [0, 0, 0, 0];
      totals[0] += this.numberValue(row.totalOrders);
      totals[1] += this.numberValue(row.orderAmount);
      totals[2] += this.numberValue(row.totalVisits);
      totals[3] += this.numberValue(row.totalCustomersCreated);
      map.set(key, totals);
    }
    return map;
  }

  private reportUserTargetMetrics(
    targets: ResolvedReportTarget[],
    userId: number
  ): ReportTargetMetrics | undefined {
    let totals: ReportTargetMetrics | undefined;
    for (const target of targets) {
      if (target.users !== null && !target.users.has(userId)) continue;
      totals ??= { totalOrders: 0, totalOrderAmount: 0, totalVisits: 0, totalNewCustomers: 0 };
      for (const { targetField } of REPORT_METRICS) {
        totals[targetField] += target.revision[targetField];
      }
    }
    return totals;
  }

  private reportEmployeeValues(
    targetMetrics: ReportTargetMetrics,
    totals: number[]
  ): Record<ReportMetricKey, ReportMetricValue | null> {
    const result = {} as Record<ReportMetricKey, ReportMetricValue | null>;
    REPORT_METRICS.forEach((metric, index) => {
      result[metric.key] = reportMetricValue(targetMetrics[metric.targetField], totals[index]);
    });
    return result;
  }

  private aggregateCharts(
    employeeRows: Array<{
      targets: Record<ReportMetricKey, { target: number; achieved: number } | null>;
    }>
  ) {
    const charts: Record<
      string,
      {
        label: string;
        unit: 'COUNT' | 'CURRENCY';
        target: number;
        achieved: number;
        achievementPercentage: number;
      }
    > = {};
    REPORT_METRICS.forEach((metric) => {
      let target = 0;
      let achieved = 0;
      for (const employee of employeeRows) {
        const value = employee.targets[metric.key];
        if (value) {
          target += value.target;
          achieved += value.achieved;
        }
      }
      charts[metric.key] = {
        label: metric.label,
        unit: metric.unit,
        target,
        achieved,
        achievementPercentage: reportPercentage(achieved, target),
      };
    });
    return charts;
  }

  async dailyReport(actor: TargetActor, body: Body, userAccess: UserAccessScope) {
    this.validateReportActor(actor);
    const filters = this.validateReportFilters(body);
    const reportDateText = filters.reportDate;
    if (typeof reportDateText !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(reportDateText)) {
      throw fail('reportDate must be YYYY-MM-DD');
    }
    const reportMoment = moment.tz(reportDateText, 'YYYY-MM-DD', true, CONFIG.REPORTING.TIMEZONE);
    if (!reportMoment.isValid() || reportMoment.format('YYYY-MM-DD') !== reportDateText)
      throw fail('Invalid reportDate');
    const reportDate = reportMoment.startOf('day').unix();
    const teamId = filters.teamId == null ? undefined : parseTeamId(filters.teamId);
    const userIds = this.reportUserIds(filters.userId)?.filter((id) =>
      isUserInAccessScope(userAccess, id)
    );
    const { page, limit, offset } = this.reportPagination(body);
    const download = body.download === true;
    const result = await this.repo.readTransaction(async (transaction) => {
      await this.validateReportTeam(actor.hostId, teamId, transaction);
      const users = await this.repo.findReportUsers(
        actor.hostId,
        userIds,
        teamId,
        transaction,
        userAccess
      );
      if (userIds?.length) {
        const found = new Set(users.map((row) => Number(row.id)));
        if (userIds.some((id) => !found.has(id)))
          throw fail('One or more users are unavailable in this host');
      }
      const endDate = reportMoment.clone().add(1, 'day').unix();
      const targets =
        users.length || userAccess.allowedUserIds === null
          ? this.resolveReportPeriod(
              await this.loadReportHistory(actor, 'DAILY', reportDate, endDate, transaction),
              reportDate
            )
          : [];
      const employees = this.normalizeReportEmployees(users);
      const applicableEmployees = employees.flatMap((employee) => {
        const targetMetrics = this.reportUserTargetMetrics(targets, employee.userId);
        return targetMetrics ? [{ employee, targetMetrics }] : [];
      });
      const summaries = applicableEmployees.length
        ? await this.repo.findReportSummaries(
            actor.hostId,
            applicableEmployees.map(({ employee }) => employee.userId),
            reportDate,
            endDate,
            transaction
          )
        : [];
      const summaryMap = this.summaryMap(summaries as ReportSummaryRow[]);
      const employeeRows = applicableEmployees.map(({ employee, targetMetrics }) => ({
        ...employee,
        targets: this.reportEmployeeValues(
          targetMetrics,
          summaryMap.get(`${employee.userId}:${reportDate}`) ?? [0, 0, 0, 0]
        ),
      }));
      const paged = employeeRows.slice(offset, offset + limit);
      return {
        reportDate: reportDateText,
        summary: { totalEmployees: employeeRows.length },
        ...(download ? {} : { pagination: reportPagination.buildPagination(employeeRows.length, page, limit) }),
        employees: (download ? employeeRows : paged).map((row) => ({
          userId: row.userId,
          employeeName: row.employeeName,
          profileImage: row.profileImage,
          targets: row.targets,
        })),
        charts: this.aggregateCharts(employeeRows),
      };
    });
    return result;
  }

  async dailyHistory(actor: TargetActor, body: Body, userAccess: UserAccessScope) {
    return this.dailyHistoryReport(actor, body, userAccess, actor.id);
  }

  async appDailyHistory(actor: TargetActor, body: Body) {
    return this.dailyHistoryReport(
      actor,
      this.appHistoryBody(actor, body, 'DAILY'),
      { allowedUserIds: [actor.id] },
      null
    );
  }

  private async dailyHistoryReport(
    actor: TargetActor,
    body: Body,
    userAccess: UserAccessScope,
    createdByUserId: number | null
  ) {
    this.validateReportActor(actor);
    const filters = this.validateReportFilters(body);
    const { page, limit, offset } = this.reportPagination(body);
    const download = body.download === true;
    const settings = await this.settings(actor.hostId);
    const reportSettings = { ...settings, timeZone: CONFIG.REPORTING.TIMEZONE };
    const userId = this.positiveReportId(filters.userId, 'userId');
    const teamId = filters.teamId == null ? undefined : parseTeamId(filters.teamId);
    if (typeof filters.startDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(filters.startDate)) {
      throw fail('startDate must be YYYY-MM-DD');
    }
    if (typeof filters.endDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(filters.endDate)) {
      throw fail('endDate must be YYYY-MM-DD');
    }
    const startMoment = moment.tz(filters.startDate, 'YYYY-MM-DD', true, CONFIG.REPORTING.TIMEZONE);
    const endMoment = moment.tz(filters.endDate, 'YYYY-MM-DD', true, CONFIG.REPORTING.TIMEZONE);
    if (!startMoment.isValid() || startMoment.format('YYYY-MM-DD') !== filters.startDate)
      throw fail('Invalid startDate');
    if (!endMoment.isValid() || endMoment.format('YYYY-MM-DD') !== filters.endDate)
      throw fail('Invalid endDate');
    if (startMoment.unix() > endMoment.unix())
      throw fail('startDate must not be greater than endDate');
    if (!isUserInAccessScope(userAccess, userId)) {
      throw createConfiguredError(
        'USER_NOT_FOUND',
        'Employee not found in this host',
        404,
        'USER_NOT_FOUND'
      );
    }
    return this.repo.readTransaction(async (transaction) => {
      await this.validateReportTeam(actor.hostId, teamId, transaction);
      const users = await this.repo.findReportUsers(
        actor.hostId,
        [userId],
        teamId,
        transaction,
        userAccess
      );
      if (users.length !== 1 || Number(users[0].id) !== userId) {
        throw createConfiguredError(
          'USER_NOT_FOUND',
          'Employee not found in this host',
          404,
          'USER_NOT_FOUND'
        );
      }
      const employee = this.normalizeReportEmployees(users)[0];
      const startDate = startMoment.clone().startOf('day').unix();
      const endDateExclusive = endMoment.clone().startOf('day').add(1, 'day').unix();
      const targets = await this.loadReportHistory(
        actor,
        'DAILY',
        startDate,
        endDateExclusive,
        transaction,
        createdByUserId
      );
      const summaries = await this.repo.findReportSummaries(
        actor.hostId,
        [userId],
        startDate,
        endDateExclusive,
        transaction
      );
      const summaryMap = this.summaryMap(summaries as ReportSummaryRow[]);
      const dailyData: Array<{
        reportDate: number;
        targets: Record<ReportMetricKey, ReportMetricValue | null>;
      }> = [];
      for (
        let cursor = endMoment.clone().startOf('day');
        cursor.unix() >= startMoment.clone().startOf('day').unix();
        cursor.subtract(1, 'day')
      ) {
        const reportDate = cursor.clone().unix();
        const targetMetrics = this.reportUserTargetMetrics(
          this.resolveReportPeriod(targets, reportDate),
          userId
        );
        if (targetMetrics)
          dailyData.push({
            reportDate,
            targets: this.reportEmployeeValues(
              targetMetrics,
              summaryMap.get(`${userId}:${reportDate}`) ?? [0, 0, 0, 0]
            ),
          });
      }
      const charts: Record<
        string,
        {
          label: string;
          unit: 'COUNT' | 'CURRENCY';
          data: Array<{ date: string; target: number; achieved: number }>;
        }
      > = {};
      REPORT_METRICS.forEach((metric) => {
        const data = dailyData.flatMap((row) => {
          const value = row.targets[metric.key];
          return value
            ? [
                {
                  date: moment
                    .unix(row.reportDate)
                    .tz(CONFIG.REPORTING.TIMEZONE)
                    .format('YYYY-MM-DD'),
                  target: value.target,
                  achieved: value.achieved,
                },
              ]
            : [];
        });
        charts[metric.key] = { label: metric.label, unit: metric.unit, data };
      });
      return {
        userId,
        employeeName: employee.employeeName,
        filters: { startDate: filters.startDate, endDate: filters.endDate },
        summary: { totalTargetDays: dailyData.length },
        ...(download ? {} : { pagination: reportPagination.buildPagination(dailyData.length, page, limit) }),
        dailyData: formatDateTimeFieldsBySettings(
          download ? dailyData : dailyData.slice(offset, offset + limit),
          reportSettings
        ),
        charts,
      };
    });
  }

  async monthlyReport(actor: TargetActor, body: Body, userAccess: UserAccessScope) {
    this.validateReportActor(actor);
    const filters = this.validateReportFilters(body);
    if (typeof filters.reportMonth !== 'string' || !/^\d{4}-\d{2}$/.test(filters.reportMonth)) {
      throw fail('reportMonth must be YYYY-MM');
    }
    const reportMonthMoment = moment.tz(
      `${filters.reportMonth}-01`,
      'YYYY-MM-DD',
      true,
      CONFIG.REPORTING.TIMEZONE
    );
    if (!reportMonthMoment.isValid() || reportMonthMoment.format('YYYY-MM') !== filters.reportMonth)
      throw fail('Invalid reportMonth');
    const reportMonth = reportMonthMoment.startOf('month').unix();
    const teamId = filters.teamId == null ? undefined : parseTeamId(filters.teamId);
    const userIds = this.reportUserIds(filters.userId)?.filter((id) =>
      isUserInAccessScope(userAccess, id)
    );
    const { page, limit, offset } = this.reportPagination(body);
    const download = body.download === true;
    return this.repo.readTransaction(async (transaction) => {
      await this.validateReportTeam(actor.hostId, teamId, transaction);
      const users = await this.repo.findReportUsers(
        actor.hostId,
        userIds,
        teamId,
        transaction,
        userAccess
      );
      if (userIds?.length) {
        const found = new Set(users.map((row) => Number(row.id)));
        if (userIds.some((id) => !found.has(id)))
          throw fail('One or more users are unavailable in this host');
      }
      const monthEnd = reportMonthMoment.clone().add(1, 'month').startOf('month');
      const targets =
        users.length || userAccess.allowedUserIds === null
          ? this.resolveReportPeriod(
              await this.loadReportHistory(
                actor,
                'MONTHLY',
                reportMonth,
                monthEnd.unix(),
                transaction
              ),
              reportMonth
            )
          : [];
      const employees = this.normalizeReportEmployees(users);
      const applicableEmployees = employees.flatMap((employee) => {
        const targetMetrics = this.reportUserTargetMetrics(targets, employee.userId);
        return targetMetrics ? [{ employee, targetMetrics }] : [];
      });
      const hostNow = moment.tz(CONFIG.REPORTING.TIMEZONE).startOf('day');
      const startRange = reportMonthMoment.clone().startOf('month');
      let endRange: moment.Moment;
      if (reportMonthMoment.isSame(hostNow, 'month')) {
        endRange = hostNow.clone().add(1, 'day');
      } else if (reportMonthMoment.isBefore(hostNow, 'month')) {
        endRange = monthEnd;
      } else {
        endRange = startRange;
      }
      const summaries = applicableEmployees.length
        ? await this.repo.findReportSummaries(
            actor.hostId,
            applicableEmployees.map(({ employee }) => employee.userId),
            startRange.unix(),
            endRange.unix(),
            transaction
          )
        : [];
      const totals = this.monthlySummaryMap(
        (summaries as ReportSummaryRow[]).filter(
          (row) =>
            Number(row.reportDate) >= startRange.unix() && Number(row.reportDate) < endRange.unix()
        )
      );
      const employeeRows = applicableEmployees.map(({ employee, targetMetrics }) => ({
        ...employee,
        targets: this.reportEmployeeValues(
          targetMetrics,
          totals.get(`${employee.userId}:${filters.reportMonth}`) ?? [0, 0, 0, 0]
        ),
      }));
      const paged = employeeRows.slice(offset, offset + limit);
      return {
        reportMonth: filters.reportMonth,
        summary: { totalEmployees: employeeRows.length },
        ...(download ? {} : { pagination: reportPagination.buildPagination(employeeRows.length, page, limit) }),
        employees: (download ? employeeRows : paged).map((row) => ({
          userId: row.userId,
          employeeName: row.employeeName,
          profileImage: row.profileImage,
          targets: row.targets,
        })),
        charts: this.aggregateCharts(employeeRows),
      };
    });
  }

  async monthlyHistory(actor: TargetActor, body: Body, userAccess: UserAccessScope) {
    return this.monthlyHistoryReport(actor, body, userAccess, actor.id);
  }

  async appMonthlyHistory(actor: TargetActor, body: Body) {
    return this.monthlyHistoryReport(
      actor,
      this.appHistoryBody(actor, body, 'MONTHLY'),
      { allowedUserIds: [actor.id] },
      null
    );
  }

  private async monthlyHistoryReport(
    actor: TargetActor,
    body: Body,
    userAccess: UserAccessScope,
    createdByUserId: number | null
  ) {
    this.validateReportActor(actor);
    const filters = this.validateReportFilters(body);
    const { page, limit, offset } = this.reportPagination(body);
    const download = body.download === true;
    const settings = await this.settings(actor.hostId);
    const reportSettings = { ...settings, timeZone: CONFIG.REPORTING.TIMEZONE };
    const userId = this.positiveReportId(filters.userId, 'userId');
    const teamId = filters.teamId == null ? undefined : parseTeamId(filters.teamId);
    if (typeof filters.startMonth !== 'string' || !/^\d{4}-\d{2}$/.test(filters.startMonth))
      throw fail('startMonth must be YYYY-MM');
    if (typeof filters.endMonth !== 'string' || !/^\d{4}-\d{2}$/.test(filters.endMonth))
      throw fail('endMonth must be YYYY-MM');
    const startMoment = moment.tz(
      `${filters.startMonth}-01`,
      'YYYY-MM-DD',
      true,
      CONFIG.REPORTING.TIMEZONE
    );
    const endMoment = moment.tz(
      `${filters.endMonth}-01`,
      'YYYY-MM-DD',
      true,
      CONFIG.REPORTING.TIMEZONE
    );
    if (!startMoment.isValid() || startMoment.format('YYYY-MM') !== filters.startMonth)
      throw fail('Invalid startMonth');
    if (!endMoment.isValid() || endMoment.format('YYYY-MM') !== filters.endMonth)
      throw fail('Invalid endMonth');
    if (startMoment.unix() > endMoment.unix())
      throw fail('startMonth must not be greater than endMonth');
    if (!isUserInAccessScope(userAccess, userId)) {
      throw createConfiguredError(
        'USER_NOT_FOUND',
        'Employee not found in this host',
        404,
        'USER_NOT_FOUND'
      );
    }
    return this.repo.readTransaction(async (transaction) => {
      await this.validateReportTeam(actor.hostId, teamId, transaction);
      const users = await this.repo.findReportUsers(
        actor.hostId,
        [userId],
        teamId,
        transaction,
        userAccess
      );
      if (users.length !== 1 || Number(users[0].id) !== userId) {
        throw createConfiguredError(
          'USER_NOT_FOUND',
          'Employee not found in this host',
          404,
          'USER_NOT_FOUND'
        );
      }
      const employee = this.normalizeReportEmployees(users)[0];
      const hostNow = moment.tz(CONFIG.REPORTING.TIMEZONE).startOf('day');
      const monthlyData: Array<{
        reportMonth: number;
        targets: Record<ReportMetricKey, ReportMetricValue | null>;
      }> = [];
      const rangeStart = startMoment.clone().startOf('month').unix();
      const finalMonthEnd = endMoment.clone().add(1, 'month').startOf('month');
      const targets = await this.loadReportHistory(
        actor,
        'MONTHLY',
        rangeStart,
        finalMonthEnd.unix(),
        transaction,
        createdByUserId
      );
      const rangeEnd = Math.max(
        rangeStart,
        Math.min(finalMonthEnd.unix(), hostNow.clone().add(1, 'day').unix())
      );
      const rangeSummaries = (await this.repo.findReportSummaries(
        actor.hostId,
        [userId],
        rangeStart,
        rangeEnd,
        transaction
      )) as ReportSummaryRow[];
      const totals = this.monthlySummaryMap(
        rangeSummaries.filter(
          (row) => Number(row.reportDate) >= rangeStart && Number(row.reportDate) < rangeEnd
        )
      );
      for (
        let cursor = endMoment.clone().startOf('month');
        cursor.unix() >= startMoment.clone().startOf('month').unix();
        cursor.subtract(1, 'month')
      ) {
        const reportMonth = cursor.clone().startOf('month').unix();
        const targetMetrics = this.reportUserTargetMetrics(
          this.resolveReportPeriod(targets, reportMonth),
          userId
        );
        if (targetMetrics)
          monthlyData.push({
            reportMonth,
            targets: this.reportEmployeeValues(
              targetMetrics,
              totals.get(`${userId}:${cursor.format('YYYY-MM')}`) ?? [0, 0, 0, 0]
            ),
          });
      }
      const charts: Record<
        string,
        {
          label: string;
          unit: 'COUNT' | 'CURRENCY';
          data: Array<{ month: string; target: number; achieved: number }>;
        }
      > = {};
      REPORT_METRICS.forEach((metric) => {
        const data = monthlyData.flatMap((row) => {
          const value = row.targets[metric.key];
          return value
            ? [
                {
                  month: moment
                    .unix(row.reportMonth)
                    .tz(CONFIG.REPORTING.TIMEZONE)
                    .format('YYYY-MM'),
                  target: value.target,
                  achieved: value.achieved,
                },
              ]
            : [];
        });
        charts[metric.key] = { label: metric.label, unit: metric.unit, data };
      });
      return {
        userId,
        employeeName: employee.employeeName,
        filters: { startMonth: filters.startMonth, endMonth: filters.endMonth },
        summary: { totalTargetMonths: monthlyData.length },
        ...(download ? {} : { pagination: reportPagination.buildPagination(monthlyData.length, page, limit) }),
        monthlyData: formatDateTimeFieldsBySettings(
          download ? monthlyData : monthlyData.slice(offset, offset + limit),
          reportSettings
        ),
        charts,
      };
    });
  }
}

export default new TargetService();
