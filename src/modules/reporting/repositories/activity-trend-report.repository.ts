import { QueryTypes } from 'sequelize';
import db from '../../../models';
import { ActivityTrendSummaryRow } from '../types/report.types';
import type { UserAccessScope } from '../../../shared/utils/user-access-scope.util';

export class ActivityTrendReportRepository {
  async getActivityTrendReport(params: {
    hostId: number;
    fromDateUnix: number;
    tillDateUnix: number;
    userAccess?: UserAccessScope;
  }): Promise<ActivityTrendSummaryRow[]> {
    const { hostId, fromDateUnix, tillDateUnix, userAccess } = params;
    const allowedUserIds = userAccess?.allowedUserIds;
    if (allowedUserIds?.length === 0) return [];

    const rows = (await db.sequelize.query(
      `SELECT reportDate,
        COUNT(DISTINCT CASE WHEN attendanceStatus = 'Present' THEN userId END) AS attendance,
        COALESCE(SUM(totalVisits), 0) AS visits,
        COALESCE(SUM(totalOrders), 0) AS orders,
        COALESCE(SUM(totalPayments), 0) AS payments
      FROM wd_user_daily_summary
      WHERE hostId = :hostId
        AND isDeleted = 0
        ${allowedUserIds ? 'AND userId IN (:allowedUserIds)' : ''}
        AND reportDate BETWEEN :fromDateUnix AND :tillDateUnix
      GROUP BY reportDate
      ORDER BY reportDate ASC`,
      {
        replacements: { hostId, fromDateUnix, tillDateUnix, ...(allowedUserIds ? { allowedUserIds } : {}) },
        type: QueryTypes.SELECT,
      }
    )) as ActivityTrendSummaryRow[];

    return rows;
  }
}

export default new ActivityTrendReportRepository();
