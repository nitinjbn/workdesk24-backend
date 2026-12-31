import { randomUUID } from 'node:crypto';
import { QueryTypes, Transaction } from 'sequelize';
import { sequelize } from '../../../models';
import { createConfiguredError } from '../../../shared/utils/error.util';

export interface ScheduledReportExecutionFilters {
  page: number;
  limit: number;
  sort: 'ASC' | 'DESC';
  scheduleId?: number;
  recipientId?: number;
  reportType?: string;
  status?: string;
  recipientPhone?: string;
  startDate?: number;
  endDate?: number;
}

export interface ClaimedReportExecution {
  id: number;
  hostId: number;
  scheduleId: number;
  recipientId: number;
  reportType: string;
  reportFilters: unknown;
  reportPeriodStart: number;
  reportPeriodEnd: number;
  timeZone: string;
  recipientPhone: string;
  recipientUserId: number | null;
  templateName: string;
  languageCode: string;
  senderHostId: number;
  whatsappTransactionId: number | null;
  messageText: string | null;
  messageParameters: unknown;
  attemptCount: number;
  workerId: string;
  processingStartedAt: number;
}

export interface ScheduledReportSendFence {
  hostId: number;
  executionId: number;
  workerId: string;
  senderHostId: number;
  recipientPhone: string;
  recipientUserId: number | null;
  templateName: string;
  languageCode: string;
  now: number;
  leaseSeconds: number;
}

export interface ScheduledReportDeliveryUpdate {
  hostId: number;
  executionId: number;
  transactionId: number;
  status: 'SENT' | 'DELIVERED' | 'READ' | 'FAILED';
  sentAt: number | null;
  deliveredAt: number | null;
  readAt: number | null;
  failedAt: number | null;
  isRetryable: boolean;
  errorMessage: string | null;
}

function validArguments(now: number, leaseSeconds: number, maxAttempts: number): void {
  if (!Number.isSafeInteger(now) || now < 0 ||
      !Number.isSafeInteger(leaseSeconds) || leaseSeconds < 1 ||
      !Number.isSafeInteger(maxAttempts) || maxAttempts < 1) {
    throw new Error('Invalid scheduled report execution arguments.');
  }
}

export class ScheduledReportExecutionRepository {
  async list(hostId: number, filters: ScheduledReportExecutionFilters) {
    const conditions = ['e.hostId=:hostId', 'e.isDeleted=0'];
    for (const field of ['scheduleId', 'recipientId', 'reportType', 'status', 'recipientPhone'] as const) {
      if (filters[field] !== undefined) conditions.push(`e.${field}=:${field}`);
    }
    if (filters.startDate !== undefined) conditions.push('e.scheduledFor >= :startDate');
    if (filters.endDate !== undefined) conditions.push('e.scheduledFor <= :endDate');
    const where = conditions.join(' AND ');
    const replacements = { ...filters, hostId, offset: (filters.page - 1) * filters.limit };
    const rows = await sequelize.query(
      'SELECT e.id,e.scheduleId,e.recipientId,e.reportType,e.scheduledFor,e.reportPeriodStart,e.reportPeriodEnd,' +
      'e.recipientName,e.recipientPhone,e.status,e.attemptCount,e.whatsappTransactionId,e.sentAt,e.deliveredAt,e.readAt,e.failedAt ' +
      `FROM wd_report_executions e WHERE ${where} ORDER BY e.id ${filters.sort} LIMIT :limit OFFSET :offset`,
      { replacements, type: QueryTypes.SELECT }
    );
    const counts = await sequelize.query<{ total: number }>(
      `SELECT COUNT(*) AS total FROM wd_report_executions e WHERE ${where}`,
      { replacements, type: QueryTypes.SELECT }
    );
    const total = Number(counts[0].total);
    return { executions: rows, pagination: { page: filters.page, limit: filters.limit, total, totalPages: Math.ceil(total / filters.limit) } };
  }

  async get(hostId: number, id: number) {
    const rows = await sequelize.query(
      'SELECT e.*,s.frequency,s.scheduleTime,s.dayOfWeek,s.dayOfMonth,w.metaMessageId ' +
      'FROM wd_report_executions e INNER JOIN wd_report_schedules s ON s.hostId=e.hostId AND s.id=e.scheduleId ' +
      'LEFT JOIN wd_whatsapp_transactions w ON w.hostId=e.hostId AND w.id=e.whatsappTransactionId AND w.isDeleted=0 ' +
      'WHERE e.hostId=:hostId AND e.id=:id AND e.isDeleted=0',
      { replacements: { hostId, id }, type: QueryTypes.SELECT }
    );
    if (!rows.length) throw createConfiguredError('SCHEDULED_REPORT_ERROR', 'Report execution not found.', 404, 'SCHEDULED_REPORT_ERROR');
    const attempts = await sequelize.query(
      'SELECT a.*,w.metaMessageId FROM wd_report_execution_attempts a ' +
      'LEFT JOIN wd_whatsapp_transactions w ON w.hostId=a.hostId AND w.id=a.whatsappTransactionId AND w.isDeleted=0 ' +
      'WHERE a.hostId=:hostId AND a.executionId=:id AND a.isDeleted=0 ORDER BY a.attemptNumber',
      { replacements: { hostId, id }, type: QueryTypes.SELECT }
    );
    return { execution: rows[0], attempts };
  }

  async queueRetry(hostId: number, id: number, now: number): Promise<void> {
    await sequelize.transaction(async (transaction) => {
      const rows = await sequelize.query<{
        status: string;
        attemptCount: number;
        whatsappTransactionId: number | null;
        messageStatus: string | null;
        isRetryable: number | null;
        scheduleEnabled: number;
        recipientEnabled: number;
        typeEnabled: number;
      }>(
        'SELECT e.status,e.attemptCount,e.whatsappTransactionId,w.status AS messageStatus,w.isRetryable,' +
        's.isEnabled AS scheduleEnabled,r.isEnabled AS recipientEnabled,t.isEnabled AS typeEnabled FROM wd_report_executions e ' +
        'INNER JOIN wd_report_schedules s ON s.hostId=e.hostId AND s.id=e.scheduleId AND s.isDeleted=0 ' +
        'INNER JOIN wd_report_schedule_recipients r ON r.hostId=e.hostId AND r.scheduleId=e.scheduleId AND r.id=e.recipientId AND r.isDeleted=0 ' +
        'INNER JOIN wd_scheduled_report_types t ON t.reportType=e.reportType AND t.isDeleted=0 ' +
        'LEFT JOIN wd_whatsapp_transactions w ON w.id=e.whatsappTransactionId AND w.hostId=e.hostId AND w.isDeleted=0 ' +
        'WHERE e.hostId=:hostId AND e.id=:id AND e.isDeleted=0 FOR UPDATE',
        { replacements: { hostId, id }, type: QueryTypes.SELECT, transaction }
      );
      if (!rows.length) throw createConfiguredError('SCHEDULED_REPORT_ERROR', 'Report execution not found.', 404, 'SCHEDULED_REPORT_ERROR');
      const row = rows[0];
      if (row.status !== 'FAILED' || Number(row.attemptCount) >= 3 || !Number(row.scheduleEnabled) || !Number(row.recipientEnabled) || !Number(row.typeEnabled) ||
          (row.whatsappTransactionId !== null && (row.messageStatus !== 'FAILED' || Number(row.isRetryable) !== 1))) {
        throw createConfiguredError('SCHEDULED_REPORT_ERROR', 'Report execution is not eligible for retry.', 409, 'SCHEDULED_REPORT_ERROR');
      }
      await sequelize.query(
        'UPDATE wd_report_executions SET nextRetryAt=:now,updatedAt=:now WHERE hostId=:hostId AND id=:id AND isDeleted=0',
        { replacements: { hostId, id, now }, transaction }
      );
    });
  }

  async claimNext(now: number, leaseSeconds: number, maxAttempts: number, reportTypes?: string[]): Promise<ClaimedReportExecution | null> {
    validArguments(now, leaseSeconds, maxAttempts);
    if (reportTypes && (!reportTypes.length || reportTypes.some((type) => !/^[A-Z_]{1,64}$/.test(type)))) {
      throw new Error('Invalid scheduled report types.');
    }
    return sequelize.transaction(async (transaction) => {
      const rows = await sequelize.query<ClaimedReportExecution & { status: string }>(
        'SELECT e.* FROM wd_report_executions e ' +
        'INNER JOIN wd_report_schedules s ON s.hostId=e.hostId AND s.id=e.scheduleId AND s.isDeleted=0 AND s.isEnabled=1 ' +
        'INNER JOIN wd_report_schedule_recipients r ON r.hostId=e.hostId AND r.scheduleId=e.scheduleId AND r.id=e.recipientId AND r.isDeleted=0 AND r.isEnabled=1 ' +
        'INNER JOIN wd_scheduled_report_types t ON t.reportType=e.reportType AND t.isDeleted=0 AND t.isEnabled=1 ' +
        'LEFT JOIN wd_whatsapp_transactions w ON w.id=e.whatsappTransactionId AND w.hostId=e.hostId AND w.isDeleted=0 ' +
        'WHERE e.isDeleted=0 AND (e.whatsappTransactionId IS NULL OR (w.status=\'FAILED\' AND w.isRetryable=1)) ' +
        (reportTypes ? 'AND e.reportType IN (:reportTypes) ' : '') +
        "AND ((e.status='PENDING' AND e.attemptCount < :maxAttempts) OR " +
        "(e.status='FAILED' AND e.nextRetryAt IS NOT NULL AND e.nextRetryAt<=:now AND e.attemptCount < :maxAttempts) OR " +
        "(e.status='PROCESSING' AND e.processingStartedAt<=:expiredAt)) " +
        'ORDER BY e.id LIMIT 1 FOR UPDATE',
        { replacements: { now, expiredAt: now - leaseSeconds, maxAttempts, ...(reportTypes ? { reportTypes } : {}) }, type: QueryTypes.SELECT, transaction }
      );
      if (!rows.length) return null;
      const execution = rows[0];
      const hostId = Number(execution.hostId);
      const executionId = Number(execution.id);
      const previousAttempt = Number(execution.attemptCount);
      if (execution.status === 'PROCESSING') {
        await sequelize.query(
          "UPDATE wd_report_execution_attempts SET status='FAILED',finishedAt=:now,errorMessage='Processing lease expired.',updatedAt=:now " +
          "WHERE hostId=:hostId AND executionId=:executionId AND attemptNumber=:previousAttempt AND status='PROCESSING'",
          { replacements: { hostId, executionId, previousAttempt, now }, transaction }
        );
        if (previousAttempt >= maxAttempts) {
          await sequelize.query(
            "UPDATE wd_report_executions SET status='FAILED',nextRetryAt=NULL,failedAt=:now," +
            "errorMessage='Processing lease expired.',workerId=NULL,processingStartedAt=NULL,updatedAt=:now WHERE hostId=:hostId AND id=:executionId",
            { replacements: { hostId, executionId, now }, transaction }
          );
          return null;
        }
      }
      const workerId = randomUUID();
      const attemptCount = previousAttempt + 1;
      await sequelize.query(
        "UPDATE wd_report_executions SET status='PROCESSING',workerId=:workerId,processingStartedAt=:now," +
        'attemptCount=:attemptCount,nextRetryAt=NULL,errorMessage=NULL,updatedAt=:now WHERE hostId=:hostId AND id=:executionId',
        { replacements: { hostId, executionId, workerId, now, attemptCount }, transaction }
      );
      await sequelize.query(
        'INSERT INTO wd_report_execution_attempts ' +
        '(hostId,executionId,attemptNumber,workerId,status,startedAt,createdAt,updatedAt) ' +
        "VALUES (:hostId,:executionId,:attemptCount,:workerId,'PROCESSING',:now,:now,:now)",
        { replacements: { hostId, executionId, attemptCount, workerId, now }, transaction }
      );
      return { ...execution, hostId, id: executionId, workerId, processingStartedAt: now, attemptCount };
    });
  }

  async storeMessage(execution: ClaimedReportExecution, messageText: string, now: number, leaseSeconds: number): Promise<boolean> {
    validArguments(now, leaseSeconds, 1);
    const affected = await sequelize.query(
      'UPDATE wd_report_executions SET messageText=:messageText,updatedAt=:now ' +
      "WHERE hostId=:hostId AND id=:id AND status='PROCESSING' AND workerId=:workerId AND processingStartedAt > :expiredAt AND isDeleted=0",
      { replacements: {
        hostId: execution.hostId, id: execution.id, workerId: execution.workerId,
        messageText, now, expiredAt: now - leaseSeconds,
      }, type: QueryTypes.BULKUPDATE }
    );
    return Number(affected) === 1;
  }

  async storeGenerated(
    execution: ClaimedReportExecution, messageText: string, parameters: Record<string, string>, now: number, leaseSeconds: number
  ): Promise<boolean> {
    validArguments(now, leaseSeconds, 1);
    const affected = await sequelize.query(
      'UPDATE wd_report_executions SET messageText=:messageText,messageParameters=:parameters,updatedAt=:now ' +
      "WHERE hostId=:hostId AND id=:id AND status='PROCESSING' AND workerId=:workerId " +
      'AND processingStartedAt > :expiredAt AND messageText IS NULL AND messageParameters IS NULL AND isDeleted=0',
      { replacements: {
        hostId: execution.hostId, id: execution.id, workerId: execution.workerId, messageText,
        parameters: JSON.stringify(parameters), now, expiredAt: now - leaseSeconds,
      }, type: QueryTypes.BULKUPDATE }
    );
    return Number(affected) === 1;
  }

  async failProcessing(execution: ClaimedReportExecution, message: string, now: number, nextRetryAt: number | null): Promise<boolean> {
    return sequelize.transaction(async (transaction) => {
      const rows = await sequelize.query<{ id: number }>(
        "SELECT id FROM wd_report_executions WHERE hostId=:hostId AND id=:id AND status='PROCESSING' AND workerId=:workerId AND isDeleted=0 FOR UPDATE",
        { replacements: { hostId: execution.hostId, id: execution.id, workerId: execution.workerId }, type: QueryTypes.SELECT, transaction }
      );
      if (!rows.length) return false;
      const replacements = {
        hostId: execution.hostId, id: execution.id, workerId: execution.workerId,
        attempt: execution.attemptCount, message, now, nextRetryAt,
      };
      await sequelize.query(
        "UPDATE wd_report_executions SET status='FAILED',failedAt=:now,nextRetryAt=:nextRetryAt,errorMessage=:message," +
        'workerId=NULL,processingStartedAt=NULL,updatedAt=:now WHERE hostId=:hostId AND id=:id',
        { replacements, transaction }
      );
      await sequelize.query(
        "UPDATE wd_report_execution_attempts SET status='FAILED',errorMessage=:message,finishedAt=:now,updatedAt=:now " +
        'WHERE hostId=:hostId AND executionId=:id AND attemptNumber=:attempt AND workerId=:workerId',
        { replacements, transaction }
      );
      return true;
    });
  }

  async lockForSend(fence: ScheduledReportSendFence, transaction: Transaction): Promise<number | null> {
    validArguments(fence.now, fence.leaseSeconds, 1);
    const rows = await sequelize.query<{
      whatsappTransactionId: number | null;
      senderHostId: number;
      recipientPhone: string;
      recipientUserId: number | null;
      templateName: string;
      languageCode: string;
    }>(
      'SELECT e.whatsappTransactionId,e.senderHostId,e.recipientPhone,e.recipientUserId,e.templateName,e.languageCode ' +
      'FROM wd_report_executions e ' +
      'INNER JOIN wd_report_schedules s ON s.hostId=e.hostId AND s.id=e.scheduleId AND s.isDeleted=0 AND s.isEnabled=1 ' +
      'INNER JOIN wd_report_schedule_recipients r ON r.hostId=e.hostId AND r.scheduleId=e.scheduleId AND r.id=e.recipientId AND r.isDeleted=0 AND r.isEnabled=1 ' +
      'INNER JOIN wd_scheduled_report_types t ON t.reportType=e.reportType AND t.isDeleted=0 AND t.isEnabled=1 ' +
      "WHERE e.hostId=:hostId AND e.id=:executionId AND e.isDeleted=0 AND e.status='PROCESSING' " +
      'AND e.workerId=:workerId AND e.processingStartedAt > :expiredAt FOR UPDATE',
      { replacements: { ...fence, expiredAt: fence.now - fence.leaseSeconds }, type: QueryTypes.SELECT, transaction }
    );
    if (!rows.length) throw new Error('Scheduled report claim is no longer eligible to send.');
    const row = rows[0];
    if (Number(row.senderHostId) !== fence.senderHostId || row.recipientPhone !== fence.recipientPhone ||
        (row.recipientUserId === null ? null : Number(row.recipientUserId)) !== fence.recipientUserId ||
        row.templateName !== fence.templateName || row.languageCode !== fence.languageCode) {
      throw new Error('Scheduled report send does not match the execution snapshot.');
    }
    return row.whatsappTransactionId === null ? null : Number(row.whatsappTransactionId);
  }

  async linkSending(fence: ScheduledReportSendFence, transactionId: number, transaction: Transaction): Promise<void> {
    const replacements = { ...fence, transactionId };
    const affected = await sequelize.query(
      "UPDATE wd_report_executions SET status='SENDING',whatsappTransactionId=:transactionId,processingStartedAt=:now," +
      'sentAt=NULL,deliveredAt=NULL,readAt=NULL,failedAt=NULL,errorMessage=NULL,nextRetryAt=NULL,updatedAt=:now ' +
      "WHERE hostId=:hostId AND id=:executionId AND workerId=:workerId AND status='PROCESSING' AND isDeleted=0",
      { replacements, type: QueryTypes.BULKUPDATE, transaction }
    );
    if (Number(affected) !== 1) throw new Error('Scheduled report claim changed during send preparation.');
    const attempts = await sequelize.query(
      "UPDATE wd_report_execution_attempts SET status='SENDING',whatsappTransactionId=:transactionId,updatedAt=:now " +
      "WHERE hostId=:hostId AND executionId=:executionId AND workerId=:workerId AND status='PROCESSING' AND isDeleted=0",
      { replacements, type: QueryTypes.BULKUPDATE, transaction }
    );
    if (Number(attempts) !== 1) throw new Error('Scheduled report attempt was not found.');
  }

  async syncDelivery(update: ScheduledReportDeliveryUpdate, transaction: Transaction): Promise<boolean> {
    const rows = await sequelize.query<{ attemptCount: number; status: string; whatsappTransactionId: number | null; workerId: string | null; nextRetryAt: number | null }>(
      'SELECT attemptCount,status,whatsappTransactionId,workerId,nextRetryAt FROM wd_report_executions ' +
      'WHERE hostId=:hostId AND id=:executionId AND isDeleted=0 FOR UPDATE',
      { replacements: { ...update }, type: QueryTypes.SELECT, transaction }
    );
    if (!rows.length) return false;
    const attempts = await sequelize.query<{ id: number }>(
      'SELECT id FROM wd_report_execution_attempts WHERE hostId=:hostId AND executionId=:executionId ' +
      'AND whatsappTransactionId=:transactionId AND isDeleted=0 FOR UPDATE',
      { replacements: { ...update }, type: QueryTypes.SELECT, transaction }
    );
    if (attempts.length !== 1) throw new Error('Scheduled report delivery attempt was not found.');
    const now = Math.floor(Date.now() / 1000);
    const attemptCount = Number(rows[0].attemptCount);
    if (!Number.isSafeInteger(attemptCount) || attemptCount < 1) throw new Error('Invalid scheduled report attempt count.');
    const nextRetryAt = rows[0].status === 'FAILED' && update.status === 'FAILED'
      ? rows[0].nextRetryAt
      : update.status === 'FAILED' && update.isRetryable && attemptCount < 3
        ? now + 60 * 2 ** (attemptCount - 1) : null;
    const replacements = { ...update, now, nextRetryAt };
    const current = Number(rows[0].whatsappTransactionId) === update.transactionId;
    if (current && !(rows[0].status === 'PROCESSING' && update.status === 'FAILED')) {
      if (rows[0].status === 'PROCESSING' && rows[0].workerId) {
        await sequelize.query(
          "UPDATE wd_report_execution_attempts SET status='FAILED',finishedAt=:now," +
          "errorMessage='Previous message was delivered before retry.',updatedAt=:now " +
          "WHERE hostId=:hostId AND executionId=:executionId AND workerId=:workerId AND status='PROCESSING' AND isDeleted=0",
          { replacements: { ...replacements, workerId: rows[0].workerId }, transaction }
        );
      }
      await sequelize.query(
        'UPDATE wd_report_executions SET status=:status,sentAt=:sentAt,deliveredAt=:deliveredAt,readAt=:readAt,failedAt=:failedAt,' +
        'errorMessage=:errorMessage,nextRetryAt=:nextRetryAt,workerId=NULL,processingStartedAt=NULL,updatedAt=:now ' +
        'WHERE hostId=:hostId AND id=:executionId AND whatsappTransactionId=:transactionId AND isDeleted=0',
        { replacements, transaction }
      );
    }
    await sequelize.query(
      'UPDATE wd_report_execution_attempts SET status=:status,errorMessage=:errorMessage,finishedAt=COALESCE(finishedAt,:now),updatedAt=:now ' +
      'WHERE hostId=:hostId AND executionId=:executionId AND whatsappTransactionId=:transactionId AND isDeleted=0',
      { replacements, transaction }
    );
    return true;
  }

  async recoverStaleSending(now: number, leaseSeconds: number): Promise<boolean> {
    validArguments(now, leaseSeconds, 1);
    return sequelize.transaction(async (transaction) => {
      const rows = await sequelize.query<{
        id: number;
        hostId: number;
        workerId: string;
        whatsappTransactionId: number | null;
      }>(
        "SELECT id,hostId,workerId,whatsappTransactionId FROM wd_report_executions WHERE status='SENDING' " +
        'AND isDeleted=0 AND processingStartedAt <= :expiredAt ORDER BY id LIMIT 1 FOR UPDATE',
        { replacements: { expiredAt: now - leaseSeconds }, type: QueryTypes.SELECT, transaction }
      );
      if (!rows.length) return false;
      const execution = rows[0];
      const hostId = Number(execution.hostId);
      const executionId = Number(execution.id);
      const transactionId = execution.whatsappTransactionId === null ? null : Number(execution.whatsappTransactionId);
      if (transactionId !== null) {
        const messages = await sequelize.query<{
          status: string;
          purpose: string;
          referenceType: string | null;
          referenceId: string | null;
          sentAt: number | null;
          deliveredAt: number | null;
          readAt: number | null;
          failedAt: number | null;
          isRetryable: number;
          errorMessage: string | null;
        }>(
          'SELECT status,purpose,referenceType,referenceId,sentAt,deliveredAt,readAt,failedAt,isRetryable,errorMessage ' +
          'FROM wd_whatsapp_transactions WHERE hostId=:hostId AND id=:transactionId AND isDeleted=0 FOR UPDATE',
          { replacements: { hostId, transactionId }, type: QueryTypes.SELECT, transaction }
        );
        const message = messages[0];
        if (message && message.purpose === 'SCHEDULED_REPORT' && message.referenceType === 'REPORT_EXECUTION' &&
            message.referenceId === String(executionId) &&
            (message.status === 'SENT' || message.status === 'DELIVERED' || message.status === 'READ' || message.status === 'FAILED')) {
          await this.syncDelivery({
            hostId, executionId, transactionId, status: message.status,
            sentAt: message.sentAt, deliveredAt: message.deliveredAt, readAt: message.readAt, failedAt: message.failedAt,
            isRetryable: Number(message.isRetryable) === 1,
            errorMessage: message.status === 'FAILED' ? message.errorMessage : null,
          }, transaction);
          return true;
        }
      }
      const attempts = await sequelize.query<{ id: number }>(
        'SELECT id FROM wd_report_execution_attempts WHERE hostId=:hostId AND executionId=:executionId ' +
        "AND workerId=:workerId AND status='SENDING' AND isDeleted=0 FOR UPDATE",
        { replacements: { hostId, executionId, workerId: execution.workerId }, type: QueryTypes.SELECT, transaction }
      );
      if (attempts.length !== 1) throw new Error('Stale scheduled report attempt was not found.');
      const replacements = { hostId, executionId, workerId: execution.workerId, now };
      await sequelize.query(
        "UPDATE wd_report_executions SET status='UNKNOWN',nextRetryAt=NULL,workerId=NULL,processingStartedAt=NULL," +
        "errorMessage='Message outcome is unknown; do not retry automatically.',updatedAt=:now WHERE hostId=:hostId AND id=:executionId",
        { replacements, transaction }
      );
      await sequelize.query(
        "UPDATE wd_report_execution_attempts SET status='UNKNOWN',finishedAt=:now," +
        "errorMessage='Message outcome is unknown; do not retry automatically.',updatedAt=:now " +
        'WHERE hostId=:hostId AND executionId=:executionId AND workerId=:workerId',
        { replacements, transaction }
      );
      return true;
    });
  }
}

export default new ScheduledReportExecutionRepository();
