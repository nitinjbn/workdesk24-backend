import { QueryTypes } from 'sequelize';
import { sequelize } from '../../../models';
import { createConfiguredError } from '../../../shared/utils/error.util';

export interface ScheduledBusinessSummaryRow {
  companyName: string;
  employeesPresent: number | string;
  visitsCompleted: number | string;
  newCustomers: number | string;
  ordersTaken: number | string;
  orderAmount: number | string;
}

export class ScheduledBusinessSummaryRepository {
  async get(hostId: number, start: number, end: number): Promise<ScheduledBusinessSummaryRow> {
    const rows = await sequelize.query<ScheduledBusinessSummaryRow>(
      'SELECT h.companyName,' +
        "(SELECT COUNT(DISTINCT a.userId) FROM wd_attendance a WHERE a.hostId=h.id AND a.isDeleted=0 AND a.attendanceStatus='Present' AND a.attendanceTime BETWEEN :start AND :end) AS employeesPresent," +
        '(SELECT COUNT(*) FROM wd_visits v WHERE v.hostId=h.id AND v.isDeleted=0 AND v.checkInTime BETWEEN :start AND :end) AS visitsCompleted,' +
        '(SELECT COUNT(*) FROM wd_customers c WHERE c.hostId=h.id AND c.isDeleted=0 AND c.createdAt BETWEEN :start AND :end) AS newCustomers,' +
        '(SELECT COUNT(*) FROM wd_orders o WHERE o.hostId=h.id AND o.isDeleted=0 AND o.orderTime BETWEEN :start AND :end) AS ordersTaken,' +
        '(SELECT COALESCE(SUM(o.totalAmount),0) FROM wd_orders o WHERE o.hostId=h.id AND o.isDeleted=0 AND o.orderTime BETWEEN :start AND :end) AS orderAmount ' +
        'FROM wd_hosts h WHERE h.id=:hostId AND h.isDeleted=0',
      { replacements: { hostId, start, end }, type: QueryTypes.SELECT }
    );
    if (!rows.length)
      throw createConfiguredError(
        'SCHEDULED_REPORT_ERROR',
        'Report host not found.',
        404,
        'SCHEDULED_REPORT_ERROR'
      );
    return rows[0];
  }
}

export default new ScheduledBusinessSummaryRepository();
