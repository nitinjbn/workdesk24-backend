import { Transaction } from 'sequelize';
import { parsePhoneNumberFromString } from 'libphonenumber-js/max';
import { createConfiguredError } from '../../../shared/utils/error.util';
import repository, { type ScheduledReportDeliveryUpdate, type ScheduledReportExecutionFilters, type ScheduledReportSendFence } from '../repositories/scheduled-report-execution.repository';
export type { ScheduledReportDeliveryUpdate, ScheduledReportSendFence } from '../repositories/scheduled-report-execution.repository';

function validId(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw createConfiguredError('SCHEDULED_REPORT_ERROR', `Invalid ${name}.`, 400, 'SCHEDULED_REPORT_ERROR');
  }
  return value;
}

export class ScheduledReportExecutionService {
  async list(hostId: number, input: Record<string, unknown>) {
    hostId = validId(hostId, 'host ID');
    const page = input.page === undefined ? 1 : validId(input.page, 'page');
    const limit = input.limit === undefined ? 20 : validId(input.limit, 'limit');
    const sort = input.sort === undefined ? 'DESC' : input.sort;
    if (limit > 100 || !Number.isSafeInteger((page - 1) * limit) || (sort !== 'ASC' && sort !== 'DESC')) {
      throw createConfiguredError('SCHEDULED_REPORT_ERROR', 'Invalid pagination or sort.', 400, 'SCHEDULED_REPORT_ERROR');
    }
    const filters: ScheduledReportExecutionFilters = { page, limit, sort };
    for (const key of ['scheduleId', 'recipientId', 'startDate', 'endDate'] as const) {
      if (input[key] !== undefined) filters[key] = validId(input[key], key);
    }
    if (filters.startDate !== undefined && filters.endDate !== undefined && filters.startDate > filters.endDate) {
      throw createConfiguredError('SCHEDULED_REPORT_ERROR', 'Invalid date range.', 400, 'SCHEDULED_REPORT_ERROR');
    }
    if (input.reportType !== undefined) {
      if (typeof input.reportType !== 'string' || !/^[A-Z_]{1,64}$/.test(input.reportType)) {
        throw createConfiguredError('SCHEDULED_REPORT_ERROR', 'Invalid report type.', 400, 'SCHEDULED_REPORT_ERROR');
      }
      filters.reportType = input.reportType;
    }
    if (input.status !== undefined) {
      if (typeof input.status !== 'string' || !['PENDING', 'PROCESSING', 'SENDING', 'SENT', 'DELIVERED', 'READ', 'FAILED', 'UNKNOWN'].includes(input.status)) {
        throw createConfiguredError('SCHEDULED_REPORT_ERROR', 'Invalid execution status.', 400, 'SCHEDULED_REPORT_ERROR');
      }
      filters.status = input.status;
    }
    if (input.recipientPhone !== undefined) {
      if (typeof input.recipientPhone !== 'string' || !/^\+[1-9]\d{6,14}$/.test(input.recipientPhone) ||
          !parsePhoneNumberFromString(input.recipientPhone)?.isValid()) {
        throw createConfiguredError('SCHEDULED_REPORT_ERROR', 'Invalid recipient phone.', 400, 'SCHEDULED_REPORT_ERROR');
      }
      filters.recipientPhone = input.recipientPhone;
    }
    return repository.list(hostId, filters);
  }

  get(hostId: number, input: Record<string, unknown>) {
    return repository.get(validId(hostId, 'host ID'), validId(input.id, 'execution ID'));
  }

  async retry(hostId: number, input: Record<string, unknown>) {
    await repository.queueRetry(validId(hostId, 'host ID'), validId(input.id, 'execution ID'), Math.floor(Date.now() / 1000));
    return { queued: true };
  }

  lockForSend(fence: ScheduledReportSendFence, transaction: Transaction) {
    return repository.lockForSend(fence, transaction);
  }

  linkSending(fence: ScheduledReportSendFence, transactionId: number, transaction: Transaction) {
    return repository.linkSending(fence, transactionId, transaction);
  }

  syncDelivery(update: ScheduledReportDeliveryUpdate, transaction: Transaction) {
    return repository.syncDelivery(update, transaction);
  }
}

export default new ScheduledReportExecutionService();
