import { parsePhoneNumberFromString } from 'libphonenumber-js/max';
import { createConfiguredError } from '../../../shared/utils/error.util';
import repository, { ScheduledReportScheduleRepository } from '../repositories/scheduled-report-schedule.repository';
import { nextScheduledReportTime, ScheduledReportTimingError, type ScheduledReportFrequency } from '../utils/scheduled-report-time.util';
import type { ScheduledReportRecipientInput, ScheduledReportScheduleInput } from '../types/scheduled-report-schedule.types';

type Body = Record<string, unknown>;

function fail(message: string): never {
  throw createConfiguredError('SCHEDULED_REPORT_ERROR', message, 400, 'SCHEDULED_REPORT_ERROR');
}

function id(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) fail(`Invalid ${name}.`);
  return value;
}

function body(value: unknown): Body {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('Expected an object.');
  return value as Body;
}

function enabled(value: unknown): boolean {
  if (typeof value !== 'boolean') fail('isEnabled must be a boolean.');
  return value;
}

function recipient(value: unknown): ScheduledReportRecipientInput {
  const input = body(value);
  const phone = input.recipientPhone;
  if (typeof phone !== 'string' || !/^\+[1-9]\d{6,14}$/.test(phone)) fail('Recipient phone must use E.164 format.');
  const parsed = parsePhoneNumberFromString(phone);
  if (!parsed?.isValid()) fail('Invalid recipient phone.');
  if (input.recipientName != null && (typeof input.recipientName !== 'string' || input.recipientName.trim().length > 200)) {
    fail('Invalid recipient name.');
  }
  return {
    ...(input.id === undefined ? {} : { id: id(input.id, 'recipient ID') }),
    recipientUserId: input.recipientUserId == null ? null : id(input.recipientUserId, 'recipient user ID'),
    recipientName: typeof input.recipientName === 'string' ? input.recipientName.trim() || null : null,
    recipientPhone: parsed.number,
    isEnabled: input.isEnabled === undefined ? true : enabled(input.isEnabled),
  };
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

export class ScheduledReportScheduleService {
  constructor(private readonly repo: ScheduledReportScheduleRepository = repository) {}

  async save(hostId: number, actorId: number, input: Body, now = nowSeconds()) {
    id(hostId, 'host ID');
    id(actorId, 'actor ID');
    if (typeof input.reportType !== 'string' || !/^[A-Z_]{1,64}$/.test(input.reportType)) fail('Invalid report type.');
    if (input.frequency !== 'DAILY' && input.frequency !== 'WEEKLY' && input.frequency !== 'MONTHLY') fail('Invalid frequency.');
    if (typeof input.scheduleTime !== 'string' || typeof input.timeZone !== 'string') fail('Schedule time and time zone are required.');
    if (input.frequency !== 'WEEKLY' && input.dayOfWeek != null) fail('dayOfWeek is only allowed for weekly schedules.');
    if (input.frequency !== 'MONTHLY' && input.dayOfMonth != null) fail('dayOfMonth is only allowed for monthly schedules.');
    if (input.dayOfWeek != null && typeof input.dayOfWeek !== 'number') fail('Invalid day of week.');
    if (input.dayOfMonth != null && typeof input.dayOfMonth !== 'number') fail('Invalid day of month.');
    const reportFilters = input.reportFilters === undefined ? {} : body(input.reportFilters);
    if (Object.keys(reportFilters).length) fail('Report filters are not supported yet.');
    let recipients: ScheduledReportRecipientInput[] | undefined;
    if (input.recipients !== undefined) {
      if (!Array.isArray(input.recipients) || input.recipients.length > 100) fail('Recipients must be an array of at most 100 entries.');
      recipients = input.recipients.map(recipient);
      const ids = recipients.flatMap((item) => item.id === undefined ? [] : [item.id]);
      if (new Set(ids).size !== ids.length) fail('Duplicate recipient IDs.');
      if (input.id === undefined && ids.length) fail('New schedules cannot include existing recipient IDs.');
    }
    const timing = {
      frequency: input.frequency as ScheduledReportFrequency,
      scheduleTime: input.scheduleTime,
      timeZone: input.timeZone,
      dayOfWeek: typeof input.dayOfWeek === 'number' ? input.dayOfWeek : null,
      dayOfMonth: typeof input.dayOfMonth === 'number' ? input.dayOfMonth : null,
    };
    let nextRunAt: number;
    try {
      nextRunAt = nextScheduledReportTime(timing, now);
    } catch (error) {
      if (error instanceof ScheduledReportTimingError) fail(error.message);
      throw error;
    }
    const schedule: ScheduledReportScheduleInput = {
      ...timing, reportType: input.reportType, reportFilters: {},
      ...(input.id === undefined ? {} : { id: id(input.id, 'schedule ID') }),
      isEnabled: input.isEnabled === undefined ? false : enabled(input.isEnabled),
      nextRunAt, recipients,
    };
    return { scheduleId: await this.repo.save(hostId, actorId, schedule, now) };
  }

  async list(hostId: number, input: Body) {
    id(hostId, 'host ID');
    const page = input.page === undefined ? 1 : id(input.page, 'page');
    const limit = input.limit === undefined ? 20 : id(input.limit, 'limit');
    if (limit > 100 || !Number.isSafeInteger((page - 1) * limit)) fail('Invalid pagination.');
    if (input.reportType !== undefined && (typeof input.reportType !== 'string' || !/^[A-Z_]{1,64}$/.test(input.reportType))) fail('Invalid report type.');
    if (input.frequency !== undefined && input.frequency !== 'DAILY' && input.frequency !== 'WEEKLY' && input.frequency !== 'MONTHLY') fail('Invalid frequency.');
    const sort = input.sort === undefined ? 'DESC' : input.sort;
    if (sort !== 'ASC' && sort !== 'DESC') fail('Invalid sort direction.');
    return this.repo.list(hostId, {
      page, limit, sort,
      ...(typeof input.reportType === 'string' ? { reportType: input.reportType } : {}),
      ...(typeof input.frequency === 'string' ? { frequency: input.frequency } : {}),
      ...(input.isEnabled === undefined ? {} : { isEnabled: enabled(input.isEnabled) }),
    });
  }

  get(hostId: number, input: Body) {
    return this.repo.get(id(hostId, 'host ID'), id(input.id, 'schedule ID'));
  }

  async updateStatus(hostId: number, input: Body, now = nowSeconds()) {
    await this.repo.updateStatus(id(hostId, 'host ID'), id(input.id, 'schedule ID'), enabled(input.isEnabled), now);
    return { updated: true };
  }

  async remove(hostId: number, input: Body, now = nowSeconds()) {
    await this.repo.remove(id(hostId, 'host ID'), id(input.id, 'schedule ID'), now);
    return { deleted: true };
  }

  async saveRecipient(hostId: number, input: Body, now = nowSeconds()) {
    const scheduleId = id(input.scheduleId, 'schedule ID');
    await this.repo.saveRecipient(id(hostId, 'host ID'), scheduleId, recipient(input.recipient), now);
    return { saved: true };
  }

  async updateRecipient(hostId: number, input: Body, remove: boolean, now = nowSeconds()) {
    await this.repo.updateRecipient(
      id(hostId, 'host ID'), id(input.scheduleId, 'schedule ID'), id(input.recipientId, 'recipient ID'),
      remove ? null : enabled(input.isEnabled), now
    );
    return remove ? { deleted: true } : { updated: true };
  }
}

export default new ScheduledReportScheduleService();
