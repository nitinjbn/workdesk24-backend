import { QueryTypes } from 'sequelize';
import { sequelize } from '../../../models';
import { nextScheduledReportTime, scheduledReportPeriod, type ScheduledReportFrequency } from '../utils/scheduled-report-time.util';

interface DueScheduleKey {
  id: number;
  hostId: number;
}

interface DueScheduleRow extends DueScheduleKey {
  frequency: ScheduledReportFrequency;
  scheduleTime: string;
  timeZone: string;
  dayOfWeek: number | null;
  dayOfMonth: number | null;
  nextRunAt: number;
  templateName: string;
  languageCode: string;
  senderType: string;
  platformHostId: number | null;
}

function storedId(value: number, name: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw new Error(`Invalid stored ${name}.`);
  return parsed;
}

function validateTypes(reportTypes?: string[]): void {
  if (reportTypes && (!reportTypes.length || reportTypes.some((type) => !/^[A-Z_]{1,64}$/.test(type)))) {
    throw new Error('Invalid scheduled report types.');
  }
}

export class ScheduledReportDiscoveryRepository {
  async dueScheduleKeys(now: number, limit: number, reportTypes?: string[]): Promise<DueScheduleKey[]> {
    if (!Number.isSafeInteger(now) || now < 0 || !Number.isInteger(limit) || limit < 1 || limit > 1000) {
      throw new Error('Invalid scheduled report discovery arguments.');
    }
    validateTypes(reportTypes);
    return sequelize.query<DueScheduleKey>(
      'SELECT s.id,s.hostId FROM wd_report_schedules s ' +
      'INNER JOIN wd_scheduled_report_types t ON t.reportType=s.reportType AND t.isDeleted=0 AND t.isEnabled=1 ' +
      'LEFT JOIN wd_scheduled_report_settings p ON p.id=1 AND p.isDeleted=0 ' +
      'WHERE s.isDeleted=0 AND s.isEnabled=1 AND s.nextRunAt<=:now ' +
      (reportTypes ? 'AND s.reportType IN (:reportTypes) ' : '') +
      "AND (t.senderType<>'WORKDESK24' OR p.platformHostId IS NOT NULL) " +
      'ORDER BY s.nextRunAt,s.id LIMIT :limit',
      { replacements: { now, limit, ...(reportTypes ? { reportTypes } : {}) }, type: QueryTypes.SELECT }
    );
  }

  async discoverOne(hostId: number, scheduleId: number, now: number, reportTypes?: string[]): Promise<boolean> {
    validateTypes(reportTypes);
    hostId = storedId(hostId, 'host ID');
    scheduleId = storedId(scheduleId, 'schedule ID');
    if (!Number.isSafeInteger(now) || now < 0) throw new Error('Invalid discovery time.');
    return sequelize.transaction(async (transaction) => {
      const rows = await sequelize.query<DueScheduleRow>(
        'SELECT s.id,s.hostId,s.frequency,s.scheduleTime,s.timeZone,s.dayOfWeek,s.dayOfMonth,s.nextRunAt,' +
        't.templateName,t.languageCode,t.senderType,p.platformHostId FROM wd_report_schedules s ' +
        'INNER JOIN wd_scheduled_report_types t ON t.reportType=s.reportType AND t.isDeleted=0 AND t.isEnabled=1 ' +
        'LEFT JOIN wd_scheduled_report_settings p ON p.id=1 AND p.isDeleted=0 ' +
        'WHERE s.hostId=:hostId AND s.id=:scheduleId AND s.isDeleted=0 AND s.isEnabled=1 AND s.nextRunAt<=:now ' +
        (reportTypes ? 'AND s.reportType IN (:reportTypes) ' : '') + 'FOR UPDATE',
        { replacements: { hostId, scheduleId, now, ...(reportTypes ? { reportTypes } : {}) }, type: QueryTypes.SELECT, transaction }
      );
      if (!rows.length) return false;
      const schedule = rows[0];
      if (schedule.senderType !== 'HOST' && schedule.senderType !== 'WORKDESK24') {
        throw new Error('Invalid stored scheduled report sender type.');
      }
      if (schedule.senderType === 'WORKDESK24' && schedule.platformHostId === null) return false;
      const senderHostId = schedule.senderType === 'HOST' ? hostId : storedId(Number(schedule.platformHostId), 'sender host ID');
      const scheduledFor = storedId(schedule.nextRunAt, 'scheduled occurrence');
      const nextRunAt = nextScheduledReportTime({
        frequency: schedule.frequency,
        scheduleTime: schedule.scheduleTime,
        timeZone: schedule.timeZone,
        dayOfWeek: schedule.dayOfWeek === null ? null : Number(schedule.dayOfWeek),
        dayOfMonth: schedule.dayOfMonth === null ? null : Number(schedule.dayOfMonth),
      }, scheduledFor);
      const period = scheduledReportPeriod(schedule.frequency, scheduledFor, schedule.timeZone);
      await sequelize.query(
        'INSERT INTO wd_report_executions ' +
        '(hostId,scheduleId,recipientId,scheduledFor,reportPeriodStart,reportPeriodEnd,reportType,reportFilters,timeZone,' +
        'createdByUserId,recipientUserId,recipientName,recipientPhone,templateName,languageCode,senderType,senderHostId,status,createdAt,updatedAt) ' +
        'SELECT s.hostId,s.id,r.id,:scheduledFor,:periodStart,:periodEnd,s.reportType,s.reportFilters,s.timeZone,' +
        "s.createdByUserId,r.recipientUserId,r.recipientName,r.recipientPhone,:templateName,:languageCode,:senderType,:senderHostId,'PENDING',:now,:now " +
        'FROM wd_report_schedules s INNER JOIN wd_report_schedule_recipients r ON r.hostId=s.hostId AND r.scheduleId=s.id ' +
        'WHERE s.hostId=:hostId AND s.id=:scheduleId AND r.isDeleted=0 AND r.isEnabled=1',
        { replacements: {
          hostId, scheduleId, scheduledFor, periodStart: period.start, periodEnd: period.end, now,
          templateName: schedule.templateName, languageCode: schedule.languageCode, senderType: schedule.senderType, senderHostId,
        }, transaction }
      );
      await sequelize.query(
        'UPDATE wd_report_schedules SET nextRunAt=:nextRunAt,lastRunAt=:scheduledFor,updatedAt=:now ' +
        'WHERE hostId=:hostId AND id=:scheduleId AND isDeleted=0',
        { replacements: { hostId, scheduleId, nextRunAt, scheduledFor, now }, transaction }
      );
      return true;
    });
  }
}

export default new ScheduledReportDiscoveryRepository();
