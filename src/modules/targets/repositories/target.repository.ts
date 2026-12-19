import { Op, QueryTypes, Transaction, WhereOptions } from 'sequelize';
import {
  EmployeeTarget,
  EmployeeTargetAssignment,
  Team,
  TeamMember,
  User,
  UserDailySummary,
  sequelize,
} from '../../../models';
import type { EmployeeTargetAttributes } from '../../../models/schemas/EmployeeTarget';

const targetAttributes = ['id', 'name', 'targetPeriod', 'applicableToAllUsers', 'startDate', 'endDate',
  'startMonth', 'endMonth', 'timeZone', 'totalOrders', 'totalOrderAmount', 'totalVisits',
  'totalNewCustomers', 'createdAt', 'updatedAt'];

export class TargetRepository {
  findReportTeam(hostId: number, teamId: number, transaction?: Transaction) {
    return Team.findOne({
      attributes: ['id'],
      where: { id: teamId, hostId, isDeleted: 0, isEnabled: 1 },
      transaction,
    });
  }

  findReportUsers(hostId: number, userIds: number[] | undefined, teamId: number | undefined) {
    const membersPromise = teamId === undefined
      ? Promise.resolve<number[] | undefined>(undefined)
      : TeamMember.findAll({
          attributes: ['userId'],
          where: { hostId, teamId, isEnabled: 1 },
          order: [['userId', 'ASC']],
          raw: true,
        }).then((rows) => rows.map((row) => Number(row.userId)).filter(Number.isSafeInteger));
    return membersPromise.then((teamUserIds) => {
      const allowedIds = teamUserIds === undefined
        ? userIds
        : userIds?.length
          ? userIds.filter((id) => teamUserIds.includes(id))
          : teamUserIds;
      if (allowedIds && allowedIds.length === 0) return [];
      return User.findAll({
        attributes: ['id', 'name', 'profileImageUrl'],
        where: {
          hostId,
          isDeleted: 0,
          ...(allowedIds ? { id: { [Op.in]: allowedIds } } : {}),
        },
        order: [['name', 'ASC'], ['id', 'ASC']],
      });
    });
  }

  findReportTargets(hostId: number, targetPeriod: 'DAILY' | 'MONTHLY', transaction?: Transaction) {
    return EmployeeTarget.findAll({
      attributes: targetAttributes,
      where: { hostId, targetPeriod, isDeleted: 0 },
      order: [['createdAt', 'ASC'], ['id', 'ASC']],
      transaction,
    });
  }

  findReportAssignments(hostId: number, targetIds: number[], transaction?: Transaction) {
    if (!targetIds.length) return Promise.resolve([]);
    return EmployeeTargetAssignment.findAll({
      attributes: ['targetId', 'userId'],
      where: { hostId, targetId: { [Op.in]: targetIds }, isDeleted: 0 },
      order: [['targetId', 'ASC'], ['userId', 'ASC']],
      transaction,
    });
  }

  findReportSummaries(
    hostId: number,
    userIds: number[],
    startReportDate: number,
    endReportDateExclusive: number
  ) {
    if (!userIds.length) return Promise.resolve([]);
    return UserDailySummary.findAll({
      attributes: [
        'userId',
        'reportDate',
        'totalOrders',
        'orderAmount',
        'totalVisits',
        'totalCustomersCreated',
      ],
      where: {
        hostId,
        userId: { [Op.in]: userIds },
        reportDate: { [Op.gte]: startReportDate, [Op.lt]: endReportDateExclusive },
        isDeleted: 0,
      },
      order: [['userId', 'ASC'], ['reportDate', 'ASC']],
    });
  }

  transaction<T>(work: (transaction: Transaction) => Promise<T>): Promise<T> {
    return sequelize.transaction(work);
  }

  findUsers(hostId: number, userIds: number[], transaction: Transaction) {
    return User.findAll({
      attributes: ['id'],
      where: { hostId, id: { [Op.in]: userIds }, isDeleted: 0 },
      order: [['id', 'ASC']],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
  }

  createTarget(
    data: Omit<EmployeeTargetAttributes, 'id' | 'isDeleted' | 'deletedAt'>,
    transaction: Transaction
  ) {
    return EmployeeTarget.create(data, { transaction });
  }

  createAssignments(hostId: number, targetId: number, userIds: number[], now: number, transaction: Transaction) {
    return EmployeeTargetAssignment.bulkCreate(
      userIds.map((userId) => ({ hostId, targetId, userId, createdAt: now, updatedAt: now })),
      { transaction }
    );
  }

  readTransaction<T>(work: (transaction: Transaction) => Promise<T>): Promise<T> {
    return sequelize.transaction({ isolationLevel: Transaction.ISOLATION_LEVELS.REPEATABLE_READ }, work);
  }

  findTimeZones(hostId: number, periods: Array<'DAILY' | 'MONTHLY'>, transaction: Transaction) {
    return EmployeeTarget.findAll({
      attributes: ['timeZone'],
      where: { hostId, isDeleted: 0, targetPeriod: { [Op.in]: periods } },
      group: ['timeZone'],
      transaction,
    });
  }

  findTarget(hostId: number, targetId: number, transaction: Transaction) {
    return EmployeeTarget.findOne({
      attributes: targetAttributes,
      where: { id: targetId, hostId, isDeleted: 0 },
      transaction,
    });
  }

  deleteTarget(hostId: number, targetId: number, now: number) {
    return EmployeeTarget.update(
      { isDeleted: 1, deletedAt: now, updatedAt: now },
      { where: { id: targetId, hostId, isDeleted: 0 } }
    );
  }

  listTargetUsers(hostId: number, targetId: number, allUsers: boolean, transaction: Transaction) {
    const sql = allUsers
      ? `SELECT u.id AS userId, u.name
         FROM wd_users AS u
         WHERE u.hostId = :hostId AND u.isDeleted = 0
         ORDER BY u.name ASC, u.id ASC`
      : `SELECT u.id AS userId, u.name
         FROM wd_employee_target_assignments AS a
         INNER JOIN wd_users AS u ON u.id = a.userId AND u.hostId = a.hostId
         WHERE a.hostId = :hostId AND a.targetId = :targetId AND a.isDeleted = 0
         ORDER BY u.name ASC, u.id ASC`;
    return sequelize.query<{ userId: number | string; name: string }>(sql, {
      replacements: allUsers ? { hostId } : { hostId, targetId },
      type: QueryTypes.SELECT,
      transaction,
    });
  }

  listTargets(
    hostId: number,
    where: WhereOptions<EmployeeTargetAttributes>,
    page: number,
    limit: number,
    userId: number | undefined,
    transaction: Transaction
  ) {
    return EmployeeTarget.findAndCountAll({
      attributes: targetAttributes,
      where: {
        [Op.and]: [
          where,
          { hostId, isDeleted: 0 },
          ...(userId === undefined ? [] : [{
            [Op.or]: [{ applicableToAllUsers: true }, { '$assignments.id$': { [Op.ne]: null } }],
          }]),
        ],
      },
      ...(userId === undefined ? {} : {
        include: [{
          model: EmployeeTargetAssignment, as: 'assignments', attributes: [], required: false,
          where: { hostId, userId, isDeleted: 0 },
        }],
        distinct: true,
        subQuery: false,
      }),
      order: [['id', 'DESC']],
      limit,
      offset: (page - 1) * limit,
      transaction,
    });
  }

  listAssignments(hostId: number, targetIds: number[], transaction: Transaction) {
    return EmployeeTargetAssignment.findAll({
      attributes: ['targetId', 'userId'],
      where: { hostId, targetId: { [Op.in]: targetIds }, isDeleted: 0 },
      order: [['targetId', 'ASC'], ['userId', 'ASC']],
      transaction,
    });
  }
}

export default new TargetRepository();
