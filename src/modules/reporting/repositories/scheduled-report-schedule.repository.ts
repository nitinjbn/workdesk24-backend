import { QueryTypes, Transaction } from 'sequelize';
import { sequelize } from '../../../models';
import { createConfiguredError } from '../../../shared/utils/error.util';
import type {
  ScheduledReportListFilters,
  ScheduledReportRecipientInput,
  ScheduledReportScheduleInput,
} from '../types/scheduled-report-schedule.types';
import { nextScheduledReportTime, type ScheduledReportTiming } from '../utils/scheduled-report-time.util';

function missing(message: string): never {
  throw createConfiguredError('SCHEDULED_REPORT_ERROR', message, 404, 'SCHEDULED_REPORT_ERROR');
}

export class ScheduledReportScheduleRepository {
  private async lockSchedule(hostId: number, id: number, transaction: Transaction) {
    const rows = await sequelize.query<{ id: number }>(
      'SELECT id FROM wd_report_schedules WHERE hostId=:hostId AND id=:id AND isDeleted=0 FOR UPDATE',
      { replacements: { hostId, id }, type: QueryTypes.SELECT, transaction }
    );
    if (!rows.length) missing('Report schedule not found.');
  }

  private async validateRecipientUsers(hostId: number, recipients: ScheduledReportRecipientInput[], transaction: Transaction) {
    const userIds = [...new Set(recipients.flatMap((recipient) => recipient.recipientUserId === null ? [] : [recipient.recipientUserId]))];
    if (!userIds.length) return;
    const rows = await sequelize.query<{ id: number }>(
      'SELECT id FROM wd_users WHERE hostId=:hostId AND id IN (:userIds) AND isDeleted=0 FOR UPDATE',
      { replacements: { hostId, userIds }, type: QueryTypes.SELECT, transaction }
    );
    if (rows.length !== userIds.length) missing('One or more recipient users were not found in this host.');
  }

  private async saveRecipients(hostId: number, scheduleId: number, recipients: ScheduledReportRecipientInput[], now: number, transaction: Transaction) {
    if (!recipients.length) return;
    await this.validateRecipientUsers(hostId, recipients, transaction);
    const recipientIds = recipients.flatMap((recipient) => recipient.id === undefined ? [] : [recipient.id]);
    if (new Set(recipientIds).size !== recipientIds.length) throw new Error('Duplicate recipient IDs.');
    if (recipientIds.length) {
      const rows = await sequelize.query<{ id: number }>(
        'SELECT id FROM wd_report_schedule_recipients WHERE hostId=:hostId AND scheduleId=:scheduleId AND id IN (:recipientIds) AND isDeleted=0 FOR UPDATE',
        { replacements: { hostId, scheduleId, recipientIds }, type: QueryTypes.SELECT, transaction }
      );
      if (rows.length !== recipientIds.length) missing('Report recipient not found.');
    }
    const replacements: Record<string, string | number | boolean | null> = { hostId, scheduleId, now };
    const values = recipients.map((recipient, index) => {
      replacements[`id${index}`] = recipient.id ?? null;
      replacements[`userId${index}`] = recipient.recipientUserId;
      replacements[`name${index}`] = recipient.recipientName;
      replacements[`phone${index}`] = recipient.recipientPhone;
      replacements[`enabled${index}`] = recipient.isEnabled;
      return `(:id${index},:hostId,:scheduleId,:userId${index},:name${index},:phone${index},:enabled${index},:now,:now)`;
    });
    await sequelize.query(
      'INSERT INTO wd_report_schedule_recipients ' +
      '(id,hostId,scheduleId,recipientUserId,recipientName,recipientPhone,isEnabled,createdAt,updatedAt) ' +
      `VALUES ${values.join(',')} ON DUPLICATE KEY UPDATE recipientUserId=VALUES(recipientUserId),` +
      'recipientName=VALUES(recipientName),recipientPhone=VALUES(recipientPhone),isEnabled=VALUES(isEnabled),updatedAt=VALUES(updatedAt)',
      { replacements, transaction }
    );
  }

  async save(hostId: number, actorId: number, input: ScheduledReportScheduleInput, now: number): Promise<number> {
    return sequelize.transaction(async (transaction) => {
      if (input.id !== undefined) await this.lockSchedule(hostId, input.id, transaction);
      const types = await sequelize.query<{ reportType: string }>(
        'SELECT reportType FROM wd_scheduled_report_types WHERE reportType=:reportType AND isDeleted=0 AND isEnabled=1 FOR UPDATE',
        { replacements: { reportType: input.reportType }, type: QueryTypes.SELECT, transaction }
      );
      if (!types.length) missing('Enabled report type not found.');
      const replacements = {
        ...input, hostId, actorId, now,
        dayOfWeek: input.dayOfWeek ?? null,
        dayOfMonth: input.dayOfMonth ?? null,
        reportFilters: JSON.stringify(input.reportFilters),
      };
      let scheduleId: number;
      if (input.id !== undefined) {
        scheduleId = input.id;
        await sequelize.query(
          'UPDATE wd_report_schedules SET reportType=:reportType,frequency=:frequency,scheduleTime=:scheduleTime,' +
          'timeZone=:timeZone,dayOfWeek=:dayOfWeek,dayOfMonth=:dayOfMonth,reportFilters=:reportFilters,' +
          'isEnabled=:isEnabled,nextRunAt=:nextRunAt,updatedAt=:now WHERE hostId=:hostId AND id=:id AND isDeleted=0',
          { replacements, transaction }
        );
      } else {
        const [id] = await sequelize.query(
          'INSERT INTO wd_report_schedules ' +
          '(hostId,reportType,frequency,scheduleTime,timeZone,dayOfWeek,dayOfMonth,reportFilters,isEnabled,nextRunAt,createdByUserId,createdAt,updatedAt) ' +
          'VALUES (:hostId,:reportType,:frequency,:scheduleTime,:timeZone,:dayOfWeek,:dayOfMonth,:reportFilters,:isEnabled,:nextRunAt,:actorId,:now,:now)',
          { replacements, type: QueryTypes.INSERT, transaction }
        );
        scheduleId = Number(id);
      }
      if (input.recipients) await this.saveRecipients(hostId, scheduleId, input.recipients, now, transaction);
      return scheduleId;
    });
  }

  async list(hostId: number, filters: ScheduledReportListFilters) {
    const conditions = ['s.hostId=:hostId', 's.isDeleted=0'];
    if (filters.reportType !== undefined) conditions.push('s.reportType=:reportType');
    if (filters.frequency !== undefined) conditions.push('s.frequency=:frequency');
    if (filters.isEnabled !== undefined) conditions.push('s.isEnabled=:isEnabled');
    const where = conditions.join(' AND ');
    const replacements = { ...filters, hostId, offset: (filters.page - 1) * filters.limit };
    const rows = await sequelize.query(
      'SELECT s.*,COALESCE(r.recipientCount,0) AS recipientCount FROM wd_report_schedules s ' +
      'LEFT JOIN (SELECT hostId,scheduleId,COUNT(*) AS recipientCount FROM wd_report_schedule_recipients ' +
      'WHERE hostId=:hostId AND isDeleted=0 GROUP BY hostId,scheduleId) r ON r.hostId=s.hostId AND r.scheduleId=s.id ' +
      `WHERE ${where} ORDER BY s.id ${filters.sort} LIMIT :limit OFFSET :offset`,
      { replacements, type: QueryTypes.SELECT }
    );
    const counts = await sequelize.query<{ total: number }>(
      `SELECT COUNT(*) AS total FROM wd_report_schedules s WHERE ${where}`,
      { replacements, type: QueryTypes.SELECT }
    );
    const total = Number(counts[0].total);
    return { schedules: rows, pagination: { page: filters.page, limit: filters.limit, total, totalPages: Math.ceil(total / filters.limit) } };
  }

  async get(hostId: number, id: number) {
    const rows = await sequelize.query(
      'SELECT * FROM wd_report_schedules WHERE hostId=:hostId AND id=:id AND isDeleted=0',
      { replacements: { hostId, id }, type: QueryTypes.SELECT }
    );
    if (!rows.length) missing('Report schedule not found.');
    const recipients = await sequelize.query(
      'SELECT * FROM wd_report_schedule_recipients WHERE hostId=:hostId AND scheduleId=:id AND isDeleted=0 ORDER BY id',
      { replacements: { hostId, id }, type: QueryTypes.SELECT }
    );
    return { schedule: rows[0], recipients };
  }

  async updateStatus(hostId: number, id: number, isEnabled: boolean, now: number): Promise<void> {
    await sequelize.transaction(async (transaction) => {
      const rows = await sequelize.query<ScheduledReportTiming & { isEnabled: number; reportType: string; nextRunAt: number }>(
        'SELECT frequency,scheduleTime,timeZone,dayOfWeek,dayOfMonth,isEnabled,reportType,nextRunAt ' +
        'FROM wd_report_schedules WHERE hostId=:hostId AND id=:id AND isDeleted=0 FOR UPDATE',
        { replacements: { hostId, id }, type: QueryTypes.SELECT, transaction }
      );
      if (!rows.length) missing('Report schedule not found.');
      const schedule = rows[0];
      if (isEnabled) {
        const types = await sequelize.query<{ reportType: string }>(
          'SELECT reportType FROM wd_scheduled_report_types WHERE reportType=:reportType AND isDeleted=0 AND isEnabled=1 FOR UPDATE',
          { replacements: { reportType: schedule.reportType }, type: QueryTypes.SELECT, transaction }
        );
        if (!types.length) missing('Enabled report type not found.');
      }
      const nextRunAt = isEnabled && !Number(schedule.isEnabled)
        ? nextScheduledReportTime(schedule, now) : Number(schedule.nextRunAt);
      await sequelize.query(
        'UPDATE wd_report_schedules SET isEnabled=:isEnabled,nextRunAt=:nextRunAt,updatedAt=:now WHERE hostId=:hostId AND id=:id AND isDeleted=0',
        { replacements: { hostId, id, isEnabled, nextRunAt, now }, transaction }
      );
    });
  }

  async remove(hostId: number, id: number, now: number): Promise<void> {
    await sequelize.transaction(async (transaction) => {
      await this.lockSchedule(hostId, id, transaction);
      await sequelize.query(
        'UPDATE wd_report_schedules SET isEnabled=0,isDeleted=1,deletedAt=:now,updatedAt=:now WHERE hostId=:hostId AND id=:id AND isDeleted=0',
        { replacements: { hostId, id, now }, transaction }
      );
    });
  }

  async saveRecipient(hostId: number, scheduleId: number, recipient: ScheduledReportRecipientInput, now: number): Promise<void> {
    await sequelize.transaction(async (transaction) => {
      await this.lockSchedule(hostId, scheduleId, transaction);
      await this.saveRecipients(hostId, scheduleId, [recipient], now, transaction);
    });
  }

  async updateRecipient(hostId: number, scheduleId: number, id: number, isEnabled: boolean | null, now: number): Promise<void> {
    await sequelize.transaction(async (transaction) => {
      await this.lockSchedule(hostId, scheduleId, transaction);
      const rows = await sequelize.query<{ id: number }>(
        'SELECT id FROM wd_report_schedule_recipients WHERE hostId=:hostId AND scheduleId=:scheduleId AND id=:id AND isDeleted=0 FOR UPDATE',
        { replacements: { hostId, scheduleId, id }, type: QueryTypes.SELECT, transaction }
      );
      if (!rows.length) missing('Report recipient not found.');
      if (isEnabled === null) {
        await sequelize.query(
          'UPDATE wd_report_schedule_recipients SET isDeleted=1,isEnabled=0,deletedAt=:now,updatedAt=:now ' +
          'WHERE hostId=:hostId AND scheduleId=:scheduleId AND id=:id AND isDeleted=0',
          { replacements: { hostId, scheduleId, id, now }, transaction }
        );
      } else {
        await sequelize.query(
          'UPDATE wd_report_schedule_recipients SET isEnabled=:isEnabled,updatedAt=:now ' +
          'WHERE hostId=:hostId AND scheduleId=:scheduleId AND id=:id AND isDeleted=0',
          { replacements: { hostId, scheduleId, id, isEnabled, now }, transaction }
        );
      }
    });
  }
}

export default new ScheduledReportScheduleRepository();
