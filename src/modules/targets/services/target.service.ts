import moment from 'moment-timezone';
import { Op, WhereOptions } from 'sequelize';
import { createConfiguredError } from '../../../shared/utils/error.util';
import { getHostDateTimeSettings } from '../../../shared/utils/host-settings.util';
import { formatDateTimeFieldsBySettings } from '../../../shared/utils/date-time-format.util';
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
}

export default new TargetService();
