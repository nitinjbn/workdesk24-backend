import moment from 'moment-timezone';
import { Op, WhereOptions } from 'sequelize';
import { createConfiguredError } from '../../../shared/utils/error.util';
import { getHostDateTimeSettings } from '../../../shared/utils/host-settings.util';
import { formatDateTimeFieldsBySettings } from '../../../shared/utils/date-time-format.util';
import reportPagination from '../../../shared/utils/report-pagination.util';
import type { HostDateTimeSettings } from '../../../shared/utils/host-settings.util';
import targetRepository, { TargetRepository } from '../repositories/target.repository';
import type EmployeeTarget from '../../../models/schemas/EmployeeTarget';
import type { EmployeeTargetAttributes } from '../../../models/schemas/EmployeeTarget';

interface TargetActor { hostId: number; id: number }
type Body = Record<string, unknown>;

function isRecord(value: unknown): value is Body {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const fail = (message: string) =>
  createConfiguredError('INVALID_TARGET_REQUEST', message, 400, 'VALIDATION_ERROR');

function periodValue(value: unknown, field: string, format: string, timeZone: string, required: boolean): number | null {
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
  if ((typeof value !== 'number' && typeof value !== 'string') ||
      (typeof value === 'string' && !/^-?\d+$/.test(value)) ||
      !Number.isSafeInteger(Number(value))) {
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
  applicableToAllUsers: boolean;
  startDate: number | null;
  endDate: number | null;
  startMonth: number | null;
  endMonth: number | null;
  timeZone: string;
  totalOrders: number;
  totalOrderAmount: number;
  totalVisits: number;
  totalNewCustomers: number;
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
  { key: 'totalOrders', label: 'Orders', unit: 'COUNT', targetField: 'totalOrders', summaryField: 'totalOrders' },
  { key: 'orderAmount', label: 'Order Amount', unit: 'CURRENCY', targetField: 'totalOrderAmount', summaryField: 'orderAmount' },
  { key: 'totalVisits', label: 'Visits', unit: 'COUNT', targetField: 'totalVisits', summaryField: 'totalVisits' },
  { key: 'newCustomers', label: 'New Customers', unit: 'COUNT', targetField: 'totalNewCustomers', summaryField: 'totalCustomersCreated' },
];

function reportStoredNumber(value: unknown, field: string): number {
  const number = typeof value === 'number' ? value : typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value) ? Number(value) : NaN;
  if (!Number.isFinite(number)) throw new Error(`Stored target has invalid ${field}`);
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
    id: storedInteger(row.id, 'ID'), name: row.name, targetPeriod: row.targetPeriod, timeZone: row.timeZone,
    applicableToAllUsers: storedApplicability(row.applicableToAllUsers),
    startDate: timestamp(row.startDate, 'startDate'), endDate: timestamp(row.endDate, 'endDate'),
    startMonth: timestamp(row.startMonth, 'startMonth'), endMonth: timestamp(row.endMonth, 'endMonth'),
    totalOrders: row.totalOrders, totalOrderAmount: row.totalOrderAmount,
    totalVisits: row.totalVisits, totalNewCustomers: row.totalNewCustomers,
    userIds, createdAt: timestamp(row.createdAt, 'createdAt'), updatedAt: timestamp(row.updatedAt, 'updatedAt'),
  };
}

function formatTargetResponse(target: ReturnType<typeof targetData>, settings: HostDateTimeSettings) {
  const { timeZone, ...data } = target;
  if (typeof timeZone !== 'string' || !moment.tz.zone(timeZone)) {
    throw new Error('Stored target has an invalid timezone');
  }
  const period = (value: number | null, inputFormat: string, displayFormat: string): [string, string] => {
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
    startDate, endDate, startMonth, endMonth,
    formattedStartDate, formattedEndDate, formattedStartMonth, formattedEndMonth,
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

  async list(actor: TargetActor, body: Body) {
    if (!Number.isSafeInteger(actor.hostId) || actor.hostId <= 0 ||
        !Number.isSafeInteger(actor.id) || actor.id <= 0) {
      throw createConfiguredError('AUTH_REQUIRED', 'Valid authenticated host and user are required', 401, 'AUTH_REQUIRED');
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw fail('Request body must be an object');
    const page = body.page === undefined ? 1 : positiveInteger(body.page, 'page');
    const limit = body.limit === undefined ? 20 : positiveInteger(body.limit, 'limit');
    if (limit > 100 || !Number.isSafeInteger((page - 1) * limit)) throw fail('Pagination is out of range; limit must not exceed 100');
    const filters = body.filters === undefined ? {} : body.filters;
    if (!isRecord(filters)) throw fail('filters must be an object');
    const input = filters;
    const targetPeriod = input.targetPeriod;
    if (targetPeriod !== undefined && targetPeriod !== 'DAILY' && targetPeriod !== 'MONTHLY') {
      throw fail('targetPeriod must be DAILY or MONTHLY');
    }
    if (input.search !== undefined && (typeof input.search !== 'string' || input.search.length > 100)) {
      throw fail('search must be a string of at most 100 characters');
    }
    const userId = input.userId == null ? undefined : positiveInteger(input.userId, 'userId');
    const ranges = {
      DAILY: {
        start: input.startDate, end: input.endDate, startField: 'startDate', endField: 'endDate', format: 'YYYY-MM-DD',
      },
      MONTHLY: {
        start: input.startMonth, end: input.endMonth, startField: 'startMonth', endField: 'endMonth', format: 'YYYY-MM',
      },
    } as const;
    for (const range of Object.values(ranges)) {
      const start = periodValue(range.start, range.startField, range.format, 'UTC', false);
      const end = periodValue(range.end, range.endField, range.format, 'UTC', false);
      if (start !== null && end !== null && end < start) throw fail('End of period must not precede start');
    }
    const periods: Array<'DAILY' | 'MONTHLY'> = targetPeriod === 'DAILY'
      ? ['DAILY']
      : targetPeriod === 'MONTHLY' ? ['MONTHLY'] : ['DAILY', 'MONTHLY'];
    const hasRange = (range: typeof ranges.DAILY | typeof ranges.MONTHLY) =>
      (range.start !== undefined && range.start !== null && range.start !== '') ||
      (range.end !== undefined && range.end !== null && range.end !== '');

    const result = await this.repo.readTransaction(async (transaction) => {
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
            ...(start === null ? {} : {
              [Op.or]: [
                { [range.endField]: null },
                { [range.endField]: { [Op.gte]: start } },
              ],
            }),
          });
        }
      }
      const search = typeof input.search === 'string' ? input.search.trim() : '';
      const where: WhereOptions<EmployeeTargetAttributes> = {
        [Op.or]: branches,
        ...(search ? { name: { [Op.like]: `%${search.replace(/[\\%_]/g, '\\$&')}%` } } : {}),
      };
      const { rows, count } = await this.repo.listTargets(actor.hostId, where, page, limit, userId, transaction);
      const explicitIds = rows.filter((row) => !storedApplicability(row.applicableToAllUsers))
        .map((row) => storedInteger(row.id, 'ID'));
      const assignments = explicitIds.length
        ? await this.repo.listAssignments(actor.hostId, explicitIds, transaction)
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
          return targetData(row, all ? [] : usersByTarget.get(id) ?? []);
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
    if (!Number.isSafeInteger(actor.hostId) || actor.hostId <= 0 ||
        !Number.isSafeInteger(actor.id) || actor.id <= 0) {
      throw createConfiguredError('AUTH_REQUIRED', 'Valid authenticated host and user are required', 401, 'AUTH_REQUIRED');
    }
    if (!isRecord(body)) throw fail('Request body must be an object');
    const targetId = positiveInteger(body.targetId, 'targetId');
    const result = await this.repo.readTransaction(async (transaction) => {
      const target = await this.repo.findTarget(actor.hostId, targetId, transaction);
      if (!target) throw createConfiguredError('TARGET_NOT_FOUND', 'Target not found', 404, 'TARGET_NOT_FOUND');
      const allUsers = storedApplicability(target.applicableToAllUsers);
      const rows = await this.repo.listTargetUsers(actor.hostId, targetId, allUsers, transaction);
      const users = rows.map((row) => ({ userId: storedInteger(row.userId, 'user ID'), name: row.name }));
      const userIds = allUsers ? [] : users.map((user) => user.userId).sort((a, b) => a - b);
      return { target: targetData(target, userIds), users };
    });
    const dateTimeSettings = await this.settings(actor.hostId);
    return { target: { ...formatTargetResponse(result.target, dateTimeSettings), users: result.users } };
  }

  async delete(actor: TargetActor, body: Body) {
    if (!Number.isSafeInteger(actor.hostId) || actor.hostId <= 0 ||
        !Number.isSafeInteger(actor.id) || actor.id <= 0) {
      throw createConfiguredError('AUTH_REQUIRED', 'Valid authenticated host and user are required', 401, 'AUTH_REQUIRED');
    }
    if (!isRecord(body)) throw fail('Request body must be an object');
    const targetId = positiveInteger(body.targetId, 'targetId');
    const [affected] = await this.repo.deleteTarget(actor.hostId, targetId, Math.floor(Date.now() / 1000));
    if (!affected) throw createConfiguredError('TARGET_NOT_FOUND', 'Target not found', 404, 'TARGET_NOT_FOUND');
    return { targetId };
  }

  async create(actor: TargetActor, body: Body) {
    if (!Number.isSafeInteger(actor.hostId) || actor.hostId <= 0 ||
        !Number.isSafeInteger(actor.id) || actor.id <= 0) {
      throw createConfiguredError('AUTH_REQUIRED', 'Valid authenticated host and user are required', 401, 'AUTH_REQUIRED');
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw fail('Request body must be an object');
    if (typeof body.name !== 'string' || !body.name.trim() || Array.from(body.name.trim()).length > 150) {
      throw fail('name must contain 1 to 150 characters');
    }
    if (body.targetPeriod !== 'DAILY' && body.targetPeriod !== 'MONTHLY') {
      throw fail('targetPeriod must be DAILY or MONTHLY');
    }
    if (typeof body.applicableToAllUsers !== 'boolean') throw fail('applicableToAllUsers must be a boolean');
    let userIds: number[] = [];
    if (!body.applicableToAllUsers) {
      if (!Array.isArray(body.userIds) || body.userIds.length === 0 ||
          body.userIds.some((id) => typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0)) {
        throw fail('userIds must contain at least one valid user ID');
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
      throw createConfiguredError('INVALID_TIME_ZONE', 'Host timezone is invalid', 500, 'INVALID_TIME_ZONE');
    }
    const daily = body.targetPeriod === 'DAILY';
    const start = periodValue(daily ? body.startDate : body.startMonth, daily ? 'startDate' : 'startMonth',
      daily ? 'YYYY-MM-DD' : 'YYYY-MM', timeZone, true);
    const end = periodValue(daily ? body.endDate : body.endMonth, daily ? 'endDate' : 'endMonth',
      daily ? 'YYYY-MM-DD' : 'YYYY-MM', timeZone, false);
    if (start === null || (end !== null && end < start)) throw fail('End of period must not precede start');
    const now = Math.floor(Date.now() / 1000);
    const data: Omit<EmployeeTargetAttributes, 'id' | 'isDeleted' | 'deletedAt'> = {
      hostId: actor.hostId, name: body.name.trim(), targetPeriod: body.targetPeriod,
      applicableToAllUsers: body.applicableToAllUsers,
      startDate: daily ? start : null, endDate: daily ? end : null,
      startMonth: daily ? null : start, endMonth: daily ? null : end,
      timeZone, ...totals, createdBy: actor.id, createdAt: now, updatedAt: now,
    };

    return this.repo.transaction(async (transaction) => {
      if (userIds.length) {
        const users = await this.repo.findUsers(actor.hostId, userIds, transaction);
        if (users.length !== userIds.length) throw fail('One or more users are unavailable in this host');
      }
      const target = await this.repo.createTarget(data, transaction);
      const targetId = Number(target.id);
      if (!Number.isSafeInteger(targetId) || targetId <= 0) {
        throw new Error('Stored target has an invalid ID');
      }
      if (userIds.length) await this.repo.createAssignments(actor.hostId, targetId, userIds, now, transaction);
      return { target: { ...target.toJSON(), applicableToAllUsers: body.applicableToAllUsers, userIds } };
    });
  }

  private validateReportActor(actor: TargetActor): void {
    if (!Number.isSafeInteger(actor.hostId) || actor.hostId <= 0 ||
        !Number.isSafeInteger(actor.id) || actor.id <= 0) {
      throw createConfiguredError('AUTH_REQUIRED', 'Valid authenticated host and user are required', 401, 'AUTH_REQUIRED');
    }
  }

  private validateReportFilters(body: Body): Body {
    if (!isRecord(body)) throw fail('Request body must be an object');
    if (!isRecord(body.filters)) throw fail('filters must be an object');
    return body.filters;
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
    if (values.length === 0 ||
        values.some((id) => typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0)) {
      throw fail('userId must be a positive employee ID or a non-empty array of positive employee IDs');
    }
    return [...new Set<number>(values)].sort((a, b) => a - b);
  }

  private async validateReportTeam(hostId: number, teamId: number | undefined): Promise<void> {
    if (teamId === undefined) return;
    const team = await this.repo.findReportTeam(hostId, teamId);
    if (!team) throw createConfiguredError('TEAM_NOT_FOUND', 'Team not found', 404, 'TEAM_NOT_FOUND');
  }

  private normalizeReportEmployees(rows: Array<{ id: number | string; name?: string | null; profileImageUrl?: string | null }>): ReportEmployee[] {
    return rows.map((row) => ({
      userId: storedInteger(row.id, 'user ID'),
      employeeName: typeof row.name === 'string' && row.name.trim() ? row.name : '',
      profileImage: typeof row.profileImageUrl === 'string' ? row.profileImageUrl : null,
    }));
  }

  private normalizeReportTargets(rows: EmployeeTarget[]): ReportTargetRow[] {
    return rows.map((row) => ({
      id: storedInteger(row.id, 'ID'),
      applicableToAllUsers: storedApplicability(row.applicableToAllUsers),
      startDate: row.startDate == null ? null : storedInteger(row.startDate, 'startDate'),
      endDate: row.endDate == null ? null : storedInteger(row.endDate, 'endDate'),
      startMonth: row.startMonth == null ? null : storedInteger(row.startMonth, 'startMonth'),
      endMonth: row.endMonth == null ? null : storedInteger(row.endMonth, 'endMonth'),
      timeZone: row.timeZone,
      totalOrders: reportStoredNumber(row.totalOrders, 'totalOrders'),
      totalOrderAmount: reportStoredNumber(row.totalOrderAmount, 'totalOrderAmount'),
      totalVisits: reportStoredNumber(row.totalVisits, 'totalVisits'),
      totalNewCustomers: reportStoredNumber(row.totalNewCustomers, 'totalNewCustomers'),
    }));
  }

  private targetAppliesToUser(
    target: ReportTargetRow,
    userId: number,
    assignments: Map<number, Set<number>>
  ): boolean {
    if (target.applicableToAllUsers) return true;
    return assignments.get(target.id)?.has(userId) === true;
  }

  private resolveDailyMetric(
    targets: ReportTargetRow[],
    assignments: Map<number, Set<number>>,
    userId: number,
    reportDate: number,
    targetField: 'totalOrders' | 'totalOrderAmount' | 'totalVisits' | 'totalNewCustomers'
  ): number | null {
    const candidates = targets.filter((target) => {
      if (!this.targetAppliesToUser(target, userId, assignments)) return false;
      if (typeof target.timeZone !== 'string' || !moment.tz.zone(target.timeZone)) return false;
      const date = moment.unix(reportDate).tz(target.timeZone).startOf('day').unix();
      return target.startDate !== null && date >= target.startDate &&
        (target.endDate === null || date <= target.endDate);
    }).sort((a, b) => (b.startDate ?? 0) - (a.startDate ?? 0) || b.id - a.id);
    return candidates.length ? reportStoredNumber(candidates[0][targetField], targetField) : null;
  }

  private resolveMonthlyMetric(
    targets: ReportTargetRow[],
    assignments: Map<number, Set<number>>,
    userId: number,
    reportMonth: number,
    targetField: 'totalOrders' | 'totalOrderAmount' | 'totalVisits' | 'totalNewCustomers'
  ): number | null {
    const candidates = targets.filter((target) =>
      this.targetAppliesToUser(target, userId, assignments) &&
      target.startMonth !== null &&
      reportMonth >= target.startMonth &&
      (target.endMonth === null || reportMonth <= target.endMonth)
    ).sort((a, b) => (b.startMonth ?? 0) - (a.startMonth ?? 0) || b.id - a.id);
    return candidates.length ? reportStoredNumber(candidates[0][targetField], targetField) : null;
  }

  private numberValue(value: unknown): number {
    return typeof value === 'number' ? value : Number(value ?? 0) || 0;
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

  private dailyEmployeeValues(
    targets: ReportTargetRow[],
    assignments: Map<number, Set<number>>,
    summaries: Map<string, number[]>,
    employee: ReportEmployee,
    reportDate: number
  ): Record<ReportMetricKey, ReportMetricValue | null> {
    const result = {} as Record<ReportMetricKey, ReportMetricValue | null>;
    const summary = summaries.get(`${employee.userId}:${reportDate}`) ?? [0, 0, 0, 0];
    REPORT_METRICS.forEach((metric, index) => {
      const target = this.resolveDailyMetric(targets, assignments, employee.userId, reportDate, metric.targetField);
      if (target === null) {
        result[metric.key] = null;
        return;
      }
      const achieved = summary[index];
      result[metric.key] = reportMetricValue(target, achieved);
    });
    return result;
  }

  private monthlyEmployeeValues(
    targets: ReportTargetRow[],
    assignments: Map<number, Set<number>>,
    summaryTotals: Record<number, number[]>,
    employee: ReportEmployee,
    reportMonth: number
  ): Record<ReportMetricKey, ReportMetricValue | null> {
    const result = {} as Record<ReportMetricKey, ReportMetricValue | null>;
    const totals = summaryTotals[employee.userId] ?? [0, 0, 0, 0];
    REPORT_METRICS.forEach((metric, index) => {
      const target = this.resolveMonthlyMetric(targets, assignments, employee.userId, reportMonth, metric.targetField);
      if (target === null) {
        result[metric.key] = null;
        return;
      }
      const achieved = totals[index];
      result[metric.key] = reportMetricValue(target, achieved);
    });
    return result;
  }

  private aggregateCharts(
    employeeRows: Array<{ targets: Record<ReportMetricKey, { target: number; achieved: number } | null> }>
  ) {
    const charts: Record<string, { label: string; unit: 'COUNT' | 'CURRENCY'; target: number; achieved: number; achievementPercentage: number }> = {};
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

  async dailyReport(actor: TargetActor, body: Body) {
    this.validateReportActor(actor);
    const filters = this.validateReportFilters(body);
    const settings = await this.settings(actor.hostId);
    if (typeof settings.timeZone !== 'string' || !moment.tz.zone(settings.timeZone)) {
      throw createConfiguredError('INVALID_TIME_ZONE', 'Host timezone is invalid', 500, 'INVALID_TIME_ZONE');
    }
    const reportDateText = filters.reportDate;
    if (typeof reportDateText !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(reportDateText)) {
      throw fail('reportDate must be YYYY-MM-DD');
    }
    const reportMoment = moment.tz(reportDateText, 'YYYY-MM-DD', true, settings.timeZone);
    if (!reportMoment.isValid() || reportMoment.format('YYYY-MM-DD') !== reportDateText) throw fail('Invalid reportDate');
    const reportDate = reportMoment.startOf('day').unix();
    const teamId = filters.teamId === undefined || filters.teamId === null
      ? undefined : this.positiveReportId(filters.teamId, 'teamId');
    const userIds = this.reportUserIds(filters.userId);
    const { page, limit, offset } = this.reportPagination(body);
    await this.validateReportTeam(actor.hostId, teamId);

    const result = await this.repo.readTransaction(async (transaction) => {
      const users = await this.repo.findReportUsers(actor.hostId, userIds, teamId);
      if (userIds?.length) {
        const found = new Set(users.map((row) => Number(row.id)));
        if (userIds.some((id) => !found.has(id))) throw fail('One or more users are unavailable in this host');
      }
      const targetRows = await this.repo.findReportTargets(actor.hostId, 'DAILY', transaction);
      const assignments = await this.repo.findReportAssignments(
        actor.hostId,
        targetRows.map((row) => storedInteger(row.id, 'ID')),
        transaction
      );
      const assignmentMap = new Map<number, Set<number>>();
      for (const assignment of assignments) {
        const targetId = storedInteger(assignment.targetId, 'assignment target ID');
        const userId = storedInteger(assignment.userId, 'assignment user ID');
        const set = assignmentMap.get(targetId) ?? new Set<number>();
        set.add(userId);
        assignmentMap.set(targetId, set);
      }
      const targets = this.normalizeReportTargets(targetRows);
      const employees = this.normalizeReportEmployees(users);
      const applicableEmployees = employees.filter((employee) =>
        REPORT_METRICS.some((metric) =>
          this.resolveDailyMetric(targets, assignmentMap, employee.userId, reportDate, metric.targetField) !== null
        )
      );
      const summaries = applicableEmployees.length
        ? await this.repo.findReportSummaries(
            actor.hostId,
            applicableEmployees.map((employee) => employee.userId),
            reportDate,
            reportDate + 86400
          )
        : [];
      const summaryMap = this.summaryMap(summaries as ReportSummaryRow[]);
      const employeeRows = applicableEmployees.map((employee) => ({
        ...employee,
        targets: this.dailyEmployeeValues(targets, assignmentMap, summaryMap, employee, reportDate),
      }));
      const paged = employeeRows.slice(offset, offset + limit);
      return {
        reportDate: reportDateText,
        summary: { totalEmployees: employeeRows.length },
        pagination: reportPagination.buildPagination(employeeRows.length, page, limit),
        employees: paged.map((row) => ({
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

  async dailyHistory(actor: TargetActor, body: Body) {
    this.validateReportActor(actor);
    const filters = this.validateReportFilters(body);
    const { page, limit, offset } = this.reportPagination(body);
    const settings = await this.settings(actor.hostId);
    if (typeof settings.timeZone !== 'string' || !moment.tz.zone(settings.timeZone)) {
      throw createConfiguredError('INVALID_TIME_ZONE', 'Host timezone is invalid', 500, 'INVALID_TIME_ZONE');
    }
    const userId = this.positiveReportId(filters.userId, 'userId');
    const teamId = filters.teamId === undefined || filters.teamId === null
      ? undefined : this.positiveReportId(filters.teamId, 'teamId');
    if (typeof filters.startDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(filters.startDate)) {
      throw fail('startDate must be YYYY-MM-DD');
    }
    if (typeof filters.endDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(filters.endDate)) {
      throw fail('endDate must be YYYY-MM-DD');
    }
    const startMoment = moment.tz(filters.startDate, 'YYYY-MM-DD', true, settings.timeZone);
    const endMoment = moment.tz(filters.endDate, 'YYYY-MM-DD', true, settings.timeZone);
    if (!startMoment.isValid() || startMoment.format('YYYY-MM-DD') !== filters.startDate) throw fail('Invalid startDate');
    if (!endMoment.isValid() || endMoment.format('YYYY-MM-DD') !== filters.endDate) throw fail('Invalid endDate');
    if (startMoment.unix() > endMoment.unix()) throw fail('startDate must not be greater than endDate');
    await this.validateReportTeam(actor.hostId, teamId);

    return this.repo.readTransaction(async (transaction) => {
      const users = await this.repo.findReportUsers(actor.hostId, [userId], teamId);
      if (users.length !== 1 || Number(users[0].id) !== userId) {
        throw createConfiguredError('USER_NOT_FOUND', 'Employee not found in this host', 404, 'USER_NOT_FOUND');
      }
      const employee = this.normalizeReportEmployees(users)[0];
      const targetRows = await this.repo.findReportTargets(actor.hostId, 'DAILY', transaction);
      const assignments = await this.repo.findReportAssignments(
        actor.hostId,
        targetRows.map((row) => storedInteger(row.id, 'ID')),
        transaction
      );
      const assignmentMap = new Map<number, Set<number>>();
      for (const assignment of assignments) {
        const targetId = storedInteger(assignment.targetId, 'assignment target ID');
        const assignedUserId = storedInteger(assignment.userId, 'assignment user ID');
        const set = assignmentMap.get(targetId) ?? new Set<number>();
        set.add(assignedUserId);
        assignmentMap.set(targetId, set);
      }
      const targets = this.normalizeReportTargets(targetRows);
      const startDate = startMoment.clone().startOf('day').unix();
      const endDateExclusive = endMoment.clone().startOf('day').add(1, 'day').unix();
      const summaries = await this.repo.findReportSummaries(
        actor.hostId,
        [userId],
        startDate,
        endDateExclusive
      );
      const summaryMap = this.summaryMap(summaries as ReportSummaryRow[]);
      const dailyData: Array<{ reportDate: number; targets: Record<ReportMetricKey, ReportMetricValue | null> }> = [];
      for (let cursor = startMoment.clone().startOf('day'); cursor.unix() <= endMoment.clone().startOf('day').unix(); cursor.add(1, 'day')) {
        const reportDate = cursor.clone().unix();
        const targetsForDate = {} as Record<ReportMetricKey, ReportMetricValue | null>;
        let hasTarget = false;
        REPORT_METRICS.forEach((metric, index) => {
          const target = this.resolveDailyMetric(targets, assignmentMap, userId, reportDate, metric.targetField);
          if (target === null) {
            targetsForDate[metric.key] = null;
            return;
          }
          hasTarget = true;
          const achieved = (summaryMap.get(`${userId}:${reportDate}`) ?? [0, 0, 0, 0])[index];
          targetsForDate[metric.key] = reportMetricValue(target, achieved);
        });
        if (hasTarget) dailyData.push({ reportDate, targets: targetsForDate });
      }
      const charts: Record<string, { label: string; unit: 'COUNT' | 'CURRENCY'; data: Array<{ date: string; target: number; achieved: number }> }> = {};
      REPORT_METRICS.forEach((metric) => {
        const data = dailyData.flatMap((row) => {
          const value = row.targets[metric.key];
          return value ? [{
            date: moment.unix(row.reportDate).tz(settings.timeZone).format('YYYY-MM-DD'),
            target: value.target,
            achieved: value.achieved,
          }] : [];
        });
        charts[metric.key] = { label: metric.label, unit: metric.unit, data };
      });
      return {
        userId,
        employeeName: employee.employeeName,
        filters: { startDate: filters.startDate, endDate: filters.endDate },
        summary: { totalTargetDays: dailyData.length },
        pagination: reportPagination.buildPagination(dailyData.length, page, limit),
        dailyData: formatDateTimeFieldsBySettings(dailyData.slice(offset, offset + limit), settings),
        charts,
      };
    });
  }

  async monthlyReport(actor: TargetActor, body: Body) {
    this.validateReportActor(actor);
    const filters = this.validateReportFilters(body);
    const settings = await this.settings(actor.hostId);
    if (typeof settings.timeZone !== 'string' || !moment.tz.zone(settings.timeZone)) {
      throw createConfiguredError('INVALID_TIME_ZONE', 'Host timezone is invalid', 500, 'INVALID_TIME_ZONE');
    }
    if (typeof filters.reportMonth !== 'string' || !/^\d{4}-\d{2}$/.test(filters.reportMonth)) {
      throw fail('reportMonth must be YYYY-MM');
    }
    const reportMonthMoment = moment.tz(`${filters.reportMonth}-01`, 'YYYY-MM-DD', true, settings.timeZone);
    if (!reportMonthMoment.isValid() || reportMonthMoment.format('YYYY-MM') !== filters.reportMonth) throw fail('Invalid reportMonth');
    const reportMonth = reportMonthMoment.startOf('month').unix();
    const teamId = filters.teamId === undefined || filters.teamId === null
      ? undefined : this.positiveReportId(filters.teamId, 'teamId');
    const userIds = this.reportUserIds(filters.userId);
    const { page, limit, offset } = this.reportPagination(body);
    await this.validateReportTeam(actor.hostId, teamId);

    return this.repo.readTransaction(async (transaction) => {
      const users = await this.repo.findReportUsers(actor.hostId, userIds, teamId);
      if (userIds?.length) {
        const found = new Set(users.map((row) => Number(row.id)));
        if (userIds.some((id) => !found.has(id))) throw fail('One or more users are unavailable in this host');
      }
      const targetRows = await this.repo.findReportTargets(actor.hostId, 'MONTHLY', transaction);
      const assignments = await this.repo.findReportAssignments(
        actor.hostId,
        targetRows.map((row) => storedInteger(row.id, 'ID')),
        transaction
      );
      const assignmentMap = new Map<number, Set<number>>();
      for (const assignment of assignments) {
        const targetId = storedInteger(assignment.targetId, 'assignment target ID');
        const assignedUserId = storedInteger(assignment.userId, 'assignment user ID');
        const set = assignmentMap.get(targetId) ?? new Set<number>();
        set.add(assignedUserId);
        assignmentMap.set(targetId, set);
      }
      const targets = this.normalizeReportTargets(targetRows);
      const employees = this.normalizeReportEmployees(users);
      const applicableEmployees = employees.filter((employee) =>
        REPORT_METRICS.some((metric) =>
          this.resolveMonthlyMetric(targets, assignmentMap, employee.userId, reportMonth, metric.targetField) !== null
        )
      );
      const hostNow = moment.tz(settings.timeZone).startOf('day');
      const monthEnd = reportMonthMoment.clone().add(1, 'month').startOf('month');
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
            applicableEmployees.map((employee) => employee.userId),
            startRange.unix(),
            endRange.unix()
          )
        : [];
      const summaryMap = this.summaryMap(summaries as ReportSummaryRow[]);
      const totalsByUser: Record<number, number[]> = {};
      for (const row of applicableEmployees) totalsByUser[row.userId] = [0, 0, 0, 0];
      for (const row of summaries as ReportSummaryRow[]) {
        const userId = Number(row.userId);
        const totals = totalsByUser[userId] ?? [0, 0, 0, 0];
        totals[0] += this.numberValue(row.totalOrders);
        totals[1] += this.numberValue(row.orderAmount);
        totals[2] += this.numberValue(row.totalVisits);
        totals[3] += this.numberValue(row.totalCustomersCreated);
        totalsByUser[userId] = totals;
      }
      const employeeRows = applicableEmployees.map((employee) => ({
        ...employee,
        targets: this.monthlyEmployeeValues(targets, assignmentMap, totalsByUser, employee, reportMonth),
      }));
      const paged = employeeRows.slice(offset, offset + limit);
      return {
        reportMonth: filters.reportMonth,
        summary: { totalEmployees: employeeRows.length },
        pagination: reportPagination.buildPagination(employeeRows.length, page, limit),
        employees: paged.map((row) => ({
          userId: row.userId,
          employeeName: row.employeeName,
          profileImage: row.profileImage,
          targets: row.targets,
        })),
        charts: this.aggregateCharts(employeeRows),
      };
    });
  }

  async monthlyHistory(actor: TargetActor, body: Body) {
    this.validateReportActor(actor);
    const filters = this.validateReportFilters(body);
    const { page, limit, offset } = this.reportPagination(body);
    const settings = await this.settings(actor.hostId);
    if (typeof settings.timeZone !== 'string' || !moment.tz.zone(settings.timeZone)) {
      throw createConfiguredError('INVALID_TIME_ZONE', 'Host timezone is invalid', 500, 'INVALID_TIME_ZONE');
    }
    const userId = this.positiveReportId(filters.userId, 'userId');
    const teamId = filters.teamId === undefined || filters.teamId === null
      ? undefined : this.positiveReportId(filters.teamId, 'teamId');
    if (typeof filters.startMonth !== 'string' || !/^\d{4}-\d{2}$/.test(filters.startMonth)) throw fail('startMonth must be YYYY-MM');
    if (typeof filters.endMonth !== 'string' || !/^\d{4}-\d{2}$/.test(filters.endMonth)) throw fail('endMonth must be YYYY-MM');
    const startMoment = moment.tz(`${filters.startMonth}-01`, 'YYYY-MM-DD', true, settings.timeZone);
    const endMoment = moment.tz(`${filters.endMonth}-01`, 'YYYY-MM-DD', true, settings.timeZone);
    if (!startMoment.isValid() || startMoment.format('YYYY-MM') !== filters.startMonth) throw fail('Invalid startMonth');
    if (!endMoment.isValid() || endMoment.format('YYYY-MM') !== filters.endMonth) throw fail('Invalid endMonth');
    if (startMoment.unix() > endMoment.unix()) throw fail('startMonth must not be greater than endMonth');
    await this.validateReportTeam(actor.hostId, teamId);

    return this.repo.readTransaction(async (transaction) => {
      const users = await this.repo.findReportUsers(actor.hostId, [userId], teamId);
      if (users.length !== 1 || Number(users[0].id) !== userId) {
        throw createConfiguredError('USER_NOT_FOUND', 'Employee not found in this host', 404, 'USER_NOT_FOUND');
      }
      const employee = this.normalizeReportEmployees(users)[0];
      const targetRows = await this.repo.findReportTargets(actor.hostId, 'MONTHLY', transaction);
      const assignments = await this.repo.findReportAssignments(
        actor.hostId,
        targetRows.map((row) => storedInteger(row.id, 'ID')),
        transaction
      );
      const assignmentMap = new Map<number, Set<number>>();
      for (const assignment of assignments) {
        const targetId = storedInteger(assignment.targetId, 'assignment target ID');
        const assignedUserId = storedInteger(assignment.userId, 'assignment user ID');
        const set = assignmentMap.get(targetId) ?? new Set<number>();
        set.add(assignedUserId);
        assignmentMap.set(targetId, set);
      }
      const targets = this.normalizeReportTargets(targetRows);
      const hostNow = moment.tz(settings.timeZone).startOf('day');
      const monthlyData: Array<{ reportMonth: number; targets: Record<ReportMetricKey, ReportMetricValue | null> }> = [];
      const rangeStart = startMoment.clone().startOf('month').unix();
      const finalMonthEnd = endMoment.clone().add(1, 'month').startOf('month');
      const rangeEnd = endMoment.isSame(hostNow, 'month')
        ? hostNow.clone().add(1, 'day').unix()
        : endMoment.isBefore(hostNow, 'month')
          ? finalMonthEnd.unix()
          : rangeStart;
      const rangeSummaries = await this.repo.findReportSummaries(
        actor.hostId,
        [userId],
        rangeStart,
        rangeEnd
      ) as ReportSummaryRow[];
      for (let cursor = startMoment.clone().startOf('month'); cursor.unix() <= endMoment.clone().startOf('month').unix(); cursor.add(1, 'month')) {
        const reportMonth = cursor.clone().startOf('month').unix();
        const targetsForMonth = {} as Record<ReportMetricKey, ReportMetricValue | null>;
        let hasTarget = false;
        let totals: number[] | null = null;
        REPORT_METRICS.forEach((metric) => {
          const target = this.resolveMonthlyMetric(targets, assignmentMap, userId, reportMonth, metric.targetField);
          if (target === null) {
            targetsForMonth[metric.key] = null;
            return;
          }
          hasTarget = true;
        });
        if (hasTarget) {
          const monthEnd = cursor.clone().add(1, 'month').startOf('month');
          const endRange = cursor.isSame(hostNow, 'month')
            ? hostNow.clone().add(1, 'day')
            : cursor.isBefore(hostNow, 'month') ? monthEnd : cursor.clone();
          totals = [0, 0, 0, 0];
          const monthStart = cursor.clone().startOf('month').unix();
          const monthEndExclusive = endRange.unix();
          for (const row of rangeSummaries) {
            const reportDate = Number(row.reportDate);
            if (reportDate < monthStart || reportDate >= monthEndExclusive) continue;
            totals[0] += this.numberValue(row.totalOrders);
            totals[1] += this.numberValue(row.orderAmount);
            totals[2] += this.numberValue(row.totalVisits);
            totals[3] += this.numberValue(row.totalCustomersCreated);
          }
          REPORT_METRICS.forEach((metric, index) => {
            const target = this.resolveMonthlyMetric(targets, assignmentMap, userId, reportMonth, metric.targetField);
            targetsForMonth[metric.key] = target === null ? null : reportMetricValue(target, totals?.[index] ?? 0);
          });
          monthlyData.push({ reportMonth, targets: targetsForMonth });
        }
      }
      const charts: Record<string, { label: string; unit: 'COUNT' | 'CURRENCY'; data: Array<{ month: string; target: number; achieved: number }> }> = {};
      REPORT_METRICS.forEach((metric) => {
        const data = monthlyData.flatMap((row) => {
          const value = row.targets[metric.key];
          return value ? [{
            month: moment.unix(row.reportMonth).tz(settings.timeZone).format('YYYY-MM'),
            target: value.target,
            achieved: value.achieved,
          }] : [];
        });
        charts[metric.key] = { label: metric.label, unit: metric.unit, data };
      });
      return {
        userId,
        employeeName: employee.employeeName,
        filters: { startMonth: filters.startMonth, endMonth: filters.endMonth },
        summary: { totalTargetMonths: monthlyData.length },
        pagination: reportPagination.buildPagination(monthlyData.length, page, limit),
        monthlyData: formatDateTimeFieldsBySettings(monthlyData.slice(offset, offset + limit), settings),
        charts,
      };
    });
  }
}

export default new TargetService();
