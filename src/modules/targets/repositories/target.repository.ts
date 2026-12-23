import { Op, QueryTypes, Transaction, WhereOptions } from 'sequelize';
import {
  EmployeeTarget,
  EmployeeTargetAssignment,
  EmployeeTargetRevision,
  Team,
  TeamMember,
  User,
  UserDailySummary,
  sequelize,
} from '../../../models';
import type { EmployeeTargetAttributes } from '../../../models/schemas/EmployeeTarget';
import type { EmployeeTargetRevisionAttributes } from '../../../models/schemas/EmployeeTargetRevision';
import { createConfiguredError } from '../../../shared/utils/error.util';
import { applyUserAccessScope, type UserAccessScope } from '../../../shared/utils/user-access-scope.util';

const targetAttributes = ['id', 'name', 'targetPeriod', 'applicableToAllUsers', 'startDate', 'endDate',
  'startMonth', 'endMonth', 'timeZone', 'totalOrders', 'totalOrderAmount', 'totalVisits',
  'totalNewCustomers', 'createdAt', 'updatedAt'];

function validateInterval(effectiveFrom: number, effectiveTo: number | null): void {
  if (!Number.isSafeInteger(effectiveFrom) ||
      (effectiveTo !== null && (!Number.isSafeInteger(effectiveTo) || effectiveTo <= effectiveFrom))) {
    throw createConfiguredError('INVALID_TARGET_INTERVAL', 'Invalid target history interval', 400, 'VALIDATION_ERROR');
  }
}

function overlapWhere(effectiveFrom: number, effectiveTo: number | null) {
  return {
    [Op.and]: [
      { [Op.or]: [{ effectiveTo: null }, { effectiveTo: { [Op.gt]: effectiveFrom } }] },
      ...(effectiveTo === null ? [] : [{ effectiveFrom: { [Op.lt]: effectiveTo } }]),
    ],
  };
}

export class TargetRepository {
  findReportTeam(hostId: number, teamId: number, transaction?: Transaction) {
    return Team.findOne({
      attributes: ['id'],
      where: { id: teamId, hostId, isDeleted: 0, isEnabled: 1 },
      transaction,
    });
  }

  findReportUsers(hostId: number, userIds: number[] | undefined, teamId: number | undefined, transaction: Transaction, userAccess: UserAccessScope) {
    const membersPromise = teamId === undefined
      ? Promise.resolve<number[] | undefined>(undefined)
      : TeamMember.findAll({
          attributes: ['userId'],
          where: { hostId, teamId, isEnabled: 1 },
          order: [['userId', 'ASC']],
          raw: true,
          transaction,
        }).then((rows) => rows.map((row) => Number(row.userId)).filter(Number.isSafeInteger));
    return membersPromise.then((teamUserIds) => {
      const allowedIds = teamUserIds === undefined
        ? userIds
        : userIds !== undefined
          ? userIds.filter((id) => teamUserIds.includes(id))
          : teamUserIds;
      if (allowedIds && allowedIds.length === 0) return [];
      return User.findAll({
        attributes: ['id', 'name', 'profileImageUrl'],
        where: applyUserAccessScope({
          hostId,
          isDeleted: 0,
          ...(allowedIds ? { id: { [Op.in]: allowedIds } } : {}),
        }, userAccess, 'id'),
        order: [['name', 'ASC'], ['id', 'ASC']],
        transaction,
      });
    });
  }

  findReportTargets(hostId: number, targetPeriod: 'DAILY' | 'MONTHLY',
    rangeStart: number, rangeEnd: number, transaction: Transaction) {
    const startField = targetPeriod === 'DAILY' ? 'startDate' : 'startMonth';
    const endField = targetPeriod === 'DAILY' ? 'endDate' : 'endMonth';
    return EmployeeTarget.findAll({
      attributes: ['id', 'startDate', 'endDate', 'startMonth', 'endMonth', 'timeZone'],
      where: {
        hostId, targetPeriod, isDeleted: 0,
        [startField]: { [Op.lt]: rangeEnd },
        [Op.or]: [{ [endField]: null }, { [endField]: { [Op.gte]: rangeStart } }],
      },
      order: [['createdAt', 'ASC'], ['id', 'ASC']],
      transaction,
    });
  }

  findReportRevisions(hostId: number, targetIds: number[], rangeStart: number, rangeEnd: number, transaction: Transaction) {
    if (!targetIds.length) return Promise.resolve([]);
    return EmployeeTargetRevision.findAll({
      attributes: ['targetId', 'effectiveFrom', 'effectiveTo', 'applicableToAllUsers',
        'totalOrders', 'totalOrderAmount', 'totalVisits', 'totalNewCustomers'],
      where: {
        hostId, targetId: { [Op.in]: targetIds }, isDeleted: 0,
        effectiveFrom: { [Op.lt]: rangeEnd },
        [Op.or]: [{ effectiveTo: null }, { effectiveTo: { [Op.gt]: rangeStart } }],
      },
      order: [['targetId', 'ASC'], ['effectiveFrom', 'ASC']],
      transaction,
    });
  }

  findReportAssignments(hostId: number, targetIds: number[], rangeStart: number, rangeEnd: number, transaction: Transaction) {
    if (!targetIds.length) return Promise.resolve([]);
    return EmployeeTargetAssignment.findAll({
      attributes: ['targetId', 'userId', 'effectiveFrom', 'effectiveTo'],
      where: {
        hostId, targetId: { [Op.in]: targetIds }, isDeleted: 0,
        [Op.and]: [
          { [Op.or]: [{ effectiveFrom: null }, { effectiveFrom: { [Op.lt]: rangeEnd } }] },
          { [Op.or]: [{ effectiveTo: null }, { effectiveTo: { [Op.gt]: rangeStart } }] },
        ],
      },
      order: [['targetId', 'ASC'], ['userId', 'ASC']],
      transaction,
    });
  }

  findReportSummaries(
    hostId: number,
    userIds: number[],
    startReportDate: number,
    endReportDateExclusive: number,
    transaction?: Transaction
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
      transaction,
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

  async lockHistoryTarget(hostId: number, targetId: number, transaction: Transaction) {
    const target = await EmployeeTarget.findOne({
      attributes: targetAttributes,
      where: { id: targetId, hostId, isDeleted: 0 },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!target) throw createConfiguredError('TARGET_NOT_FOUND', 'Target not found', 404, 'TARGET_NOT_FOUND');
    return target;
  }

  findHistoryRevisions(hostId: number, targetId: number, transaction: Transaction) {
    return EmployeeTargetRevision.findAll({
      where: { hostId, targetId, isDeleted: 0 },
      order: [['effectiveFrom', 'ASC'], ['id', 'ASC']],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
  }

  findHistoryAssignments(hostId: number, targetId: number, transaction: Transaction) {
    return EmployeeTargetAssignment.findAll({
      where: { hostId, targetId, isDeleted: 0 },
      order: [['userId', 'ASC'], ['effectiveFrom', 'ASC'], ['id', 'ASC']],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
  }

  async updateRevision(
    hostId: number,
    targetId: number,
    revisionId: number,
    values: Partial<Pick<EmployeeTargetRevisionAttributes,
      'effectiveFrom' | 'effectiveTo' | 'totalOrders' | 'totalOrderAmount' | 'totalVisits' | 'totalNewCustomers' |
      'applicableToAllUsers' | 'updatedAt' | 'isDeleted' | 'deletedAt'>>,
    transaction: Transaction
  ): Promise<void> {
    const [affected] = await EmployeeTargetRevision.update(values, {
      where: { hostId, targetId, id: revisionId, isDeleted: 0 }, transaction,
    });
    if (affected !== 1) throw new Error('Target revision update failed');
  }

  async updateAssignments(
    hostId: number,
    targetId: number,
    assignmentIds: number[],
    values: { effectiveFrom?: number; effectiveTo?: number; isDeleted?: number; deletedAt?: number; updatedAt: number },
    transaction: Transaction
  ): Promise<void> {
    const [affected] = await EmployeeTargetAssignment.update(values, {
      where: { hostId, targetId, id: { [Op.in]: assignmentIds }, isDeleted: 0 }, transaction,
    });
    if (affected !== assignmentIds.length) throw new Error('Target assignment update failed');
  }

  async updateTarget(
    hostId: number,
    targetId: number,
    values: Partial<Pick<EmployeeTargetAttributes,
      'name' | 'totalOrders' | 'totalOrderAmount' | 'totalVisits' | 'totalNewCustomers' |
      'applicableToAllUsers' | 'startDate' | 'endDate' | 'startMonth' | 'endMonth' | 'updatedAt'>>,
    transaction: Transaction
  ): Promise<void> {
    const [affected] = await EmployeeTarget.update(values, {
      where: { hostId, id: targetId, isDeleted: 0 }, transaction,
    });
    if (affected !== 1) throw new Error('Target update failed');
  }

  async createRevision(
    data: Omit<EmployeeTargetRevisionAttributes, 'id' | 'isDeleted' | 'deletedAt'>,
    transaction: Transaction
  ) {
    validateInterval(data.effectiveFrom, data.effectiveTo);
    await this.lockHistoryTarget(data.hostId, data.targetId, transaction);
    const overlap = await EmployeeTargetRevision.findOne({
      attributes: ['id'],
      where: {
        hostId: data.hostId, targetId: data.targetId, isDeleted: 0,
        ...overlapWhere(data.effectiveFrom, data.effectiveTo),
      },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (overlap) {
      throw createConfiguredError('TARGET_REVISION_OVERLAP', 'Target revision overlaps existing history', 409, 'TARGET_REVISION_OVERLAP');
    }
    return EmployeeTargetRevision.create(data, { transaction });
  }

  async createAssignments(
    hostId: number,
    targetId: number,
    userIds: number[],
    effectiveFrom: number,
    effectiveTo: number | null,
    now: number,
    transaction: Transaction
  ) {
    validateInterval(effectiveFrom, effectiveTo);
    if (!userIds.length || userIds.some((id) => !Number.isSafeInteger(id) || id <= 0) ||
        new Set(userIds).size !== userIds.length) {
      throw createConfiguredError('INVALID_TARGET_ASSIGNMENTS', 'Invalid target assignment users', 400, 'VALIDATION_ERROR');
    }
    await this.lockHistoryTarget(hostId, targetId, transaction);
    const overlap = await EmployeeTargetAssignment.findOne({
      attributes: ['id'],
      where: {
        hostId, targetId, userId: { [Op.in]: userIds }, isDeleted: 0,
        [Op.or]: [
          { effectiveFrom: null },
          overlapWhere(effectiveFrom, effectiveTo),
        ],
      },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (overlap) {
      throw createConfiguredError('TARGET_ASSIGNMENT_OVERLAP', 'Target assignment overlaps existing or unknown history', 409, 'TARGET_ASSIGNMENT_OVERLAP');
    }
    return EmployeeTargetAssignment.bulkCreate(
      userIds.map((userId) => ({
        hostId, targetId, userId, effectiveFrom, effectiveTo, createdAt: now, updatedAt: now,
      })),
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

  listTargetUsers(hostId: number, targetId: number, allUsers: boolean, asOf: number, transaction: Transaction) {
    const sql = allUsers
      ? `SELECT u.id AS userId, u.name
         FROM wd_users AS u
         WHERE u.hostId = :hostId AND u.isDeleted = 0
         ORDER BY u.name ASC, u.id ASC`
      : `SELECT DISTINCT u.id AS userId, u.name
         FROM wd_employee_target_assignments AS a
         INNER JOIN wd_users AS u ON u.id = a.userId AND u.hostId = a.hostId
         WHERE a.hostId = :hostId AND a.targetId = :targetId AND a.isDeleted = 0
           AND a.effectiveFrom <= :asOf AND (a.effectiveTo IS NULL OR a.effectiveTo > :asOf)
         ORDER BY u.name ASC, u.id ASC`;
    return sequelize.query<{ userId: number | string; name: string }>(sql, {
      replacements: allUsers ? { hostId } : { hostId, targetId, asOf },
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
    asOf: number,
    userAccess: UserAccessScope,
    transaction: Transaction
  ) {
    const allowedUserIds = userAccess.allowedUserIds === null ? null :
      userAccess.allowedUserIds.map((id) => sequelize.escape(id)).join(', ') || 'NULL';
    return EmployeeTarget.findAndCountAll({
      attributes: targetAttributes,
      where: {
        [Op.and]: [
          where,
          { hostId, isDeleted: 0 },
          ...(allowedUserIds === null ? [] : userAccess.allowedUserIds?.length === 0 ? [{
            id: { [Op.in]: [] },
          }] : [{
            [Op.or]: [
              { applicableToAllUsers: true },
              sequelize.literal(`EXISTS (
                SELECT 1 FROM wd_employee_target_assignments AS a
                WHERE a.hostId = EmployeeTarget.hostId AND a.targetId = EmployeeTarget.id
                  AND a.userId IN (${allowedUserIds}) AND a.isDeleted = 0
                  AND a.effectiveFrom <= ${sequelize.escape(asOf)}
                  AND (a.effectiveTo IS NULL OR a.effectiveTo > ${sequelize.escape(asOf)})
              )`),
            ],
          }]),
          ...(userId === undefined ? [] : [{
            [Op.or]: [
              { applicableToAllUsers: true },
              sequelize.literal(`EXISTS (
                SELECT 1 FROM wd_employee_target_assignments AS a
                WHERE a.hostId = EmployeeTarget.hostId AND a.targetId = EmployeeTarget.id
                  AND a.userId = ${sequelize.escape(userId)} AND a.isDeleted = 0
                  AND a.effectiveFrom <= ${sequelize.escape(asOf)}
                  AND (a.effectiveTo IS NULL OR a.effectiveTo > ${sequelize.escape(asOf)})
              )`),
            ],
          }]),
        ],
      },
      order: [['id', 'DESC']],
      limit,
      offset: (page - 1) * limit,
      transaction,
    });
  }

  listAssignments(hostId: number, targetIds: number[], asOf: number, userAccess: UserAccessScope, transaction: Transaction) {
    return EmployeeTargetAssignment.findAll({
      attributes: ['targetId', 'userId'],
      where: applyUserAccessScope({
        hostId, targetId: { [Op.in]: targetIds }, isDeleted: 0,
        effectiveFrom: { [Op.lte]: asOf },
        [Op.or]: [{ effectiveTo: null }, { effectiveTo: { [Op.gt]: asOf } }],
      }, userAccess, 'userId'),
      group: ['targetId', 'userId'],
      order: [['targetId', 'ASC'], ['userId', 'ASC']],
      transaction,
    });
  }
}

export default new TargetRepository();
