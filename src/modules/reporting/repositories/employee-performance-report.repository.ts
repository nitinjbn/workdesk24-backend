import { QueryTypes } from 'sequelize';
import db from '../../../models';
import type { UserAccessScope } from '../../../shared/utils/user-access-scope.util';

export interface EmployeePerformanceEmployeeRow {
  id: number;
  name: string | null;
  employeeCode: string | null;
}

export interface EmployeePerformanceActivityRow {
  userId: number;
  totalVisits: number;
  totalOrders: number;
  orderAmount: number;
  totalPayments: number;
  paymentAmount: number;
  totalFeedbacks: number;
  totalImages: number;
  workingMinutes: number;
  travelDistance: number;
}

export interface EmployeePerformanceCustomerRow {
  userId: number;
  customersCreated: number;
}

export class EmployeePerformanceReportRepository {
  async teamExists(hostId: number, teamId: number): Promise<boolean> {
    const team = await db.Team.findOne({
      attributes: ['id'],
      where: { id: teamId, hostId, isEnabled: 1, isDeleted: 0 },
      raw: true,
    });
    return Boolean(team);
  }

  async getEmployees(
    hostId: number,
    teamId?: number,
    userId?: number,
    userAccess?: UserAccessScope
  ): Promise<EmployeePerformanceEmployeeRow[]> {
    const allowedUserIds = userAccess?.allowedUserIds;
    if (allowedUserIds?.length === 0) return [];
    const teamJoin = teamId
      ? `INNER JOIN wd_team_members tm
         ON tm.hostId = u.hostId AND tm.userId = u.id
         AND tm.teamId = :teamId AND tm.isEnabled = 1`
      : '';
    const rows = await db.sequelize.query(
      `SELECT DISTINCT u.id, u.name, u.employeeCode
       FROM wd_users u
       ${teamJoin}
       WHERE u.hostId = :hostId
         AND u.isDeleted = 0
         AND u.isFieldAppUser = 1
         AND u.accountStatus = 'ACTIVE'
         ${userId ? 'AND u.id = :userId' : ''}
         ${allowedUserIds ? 'AND u.id IN (:allowedUserIds)' : ''}
       ORDER BY u.name ASC, u.id ASC`,
      {
        replacements: {
          hostId, ...(teamId ? { teamId } : {}), ...(userId ? { userId } : {}),
          ...(allowedUserIds ? { allowedUserIds } : {}),
        },
        type: QueryTypes.SELECT,
      }
    );
    return rows as EmployeePerformanceEmployeeRow[];
  }

  async getDailyActivity(
    hostId: number,
    startUnix: number,
    endUnix: number,
    userIds: number[]
  ): Promise<EmployeePerformanceActivityRow[]> {
    if (!userIds.length) return [];
    const rows = await db.sequelize.query(
      `SELECT userId,
        COALESCE(SUM(totalVisits), 0) AS totalVisits,
        COALESCE(SUM(totalOrders), 0) AS totalOrders,
        COALESCE(SUM(orderAmount), 0) AS orderAmount,
        COALESCE(SUM(totalPayments), 0) AS totalPayments,
        COALESCE(SUM(paymentAmount), 0) AS paymentAmount,
        COALESCE(SUM(totalFeedbacks), 0) AS totalFeedbacks,
        COALESCE(SUM(totalImages), 0) AS totalImages,
        COALESCE(SUM(workingMinutes), 0) AS workingMinutes,
        COALESCE(SUM(travelDistance), 0) AS travelDistance
       FROM wd_user_daily_summary
       WHERE hostId = :hostId
         AND isDeleted = 0
         AND reportDate BETWEEN :startUnix AND :endUnix
         AND userId IN (:userIds)
       GROUP BY userId`,
      {
        replacements: { hostId, startUnix, endUnix, userIds },
        type: QueryTypes.SELECT,
      }
    );
    return rows as EmployeePerformanceActivityRow[];
  }

  async getCustomerCreations(
    hostId: number,
    startUnix: number,
    endUnix: number,
    userIds: number[]
  ): Promise<EmployeePerformanceCustomerRow[]> {
    if (!userIds.length) return [];
    const rows = await db.sequelize.query(
      `SELECT createdByUserId AS userId,
        COUNT(*) AS customersCreated
       FROM wd_customers
       WHERE hostId = :hostId
         AND isDeleted = 0
         AND createdByUserId IS NOT NULL
         AND createdByUserId IN (:userIds)
         AND createdAt BETWEEN :startUnix AND :endUnix
       GROUP BY createdByUserId`,
      {
        replacements: { hostId, startUnix, endUnix, userIds },
        type: QueryTypes.SELECT,
      }
    );
    return rows as EmployeePerformanceCustomerRow[];
  }
}

export default new EmployeePerformanceReportRepository();
