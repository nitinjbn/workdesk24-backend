import { FindAndCountOptions, Op, QueryTypes, Transaction, WhereOptions } from 'sequelize';
import {
  BeatPlan,
  Customer,
  CustomerUserAssignment,
  User,
  Visit,
  VisitPlan,
  VisitPlanHistory,
  VisitPlanRescheduleOperation,
  sequelize,
} from '../../../models';
import type { VisitPlanStatus } from '../../../models/schemas/VisitPlan';
import type { VisitPlanRescheduleOperationCreationAttributes } from '../../../models/schemas/VisitPlanRescheduleOperation';
import type { VisitDashboardAggregate, VisitDashboardScope } from '../types/visit-dashboard.types';

export class VisitPlanRepository {
  async beatTimeZones(hostId: number, transaction?: Transaction) {
    return BeatPlan.findAll({
      attributes: ['timeZone'],
      where: { hostId },
      group: ['timeZone'],
      raw: true,
      transaction,
    });
  }

  async beatTimeZone(hostId: number, beatPlanId: number, transaction?: Transaction) {
    return BeatPlan.findOne({
      attributes: ['timeZone'],
      where: { hostId, id: beatPlanId },
      transaction,
      raw: true,
    });
  }

  async dashboard(scope: VisitDashboardScope): Promise<VisitDashboardAggregate[]> {
    let range = [
      scope.startUnix === null ? null : 'p.scheduledDate >= :startUnix',
      scope.endUnix === null ? null : 'p.scheduledDate < :endUnix',
    ].filter(Boolean).join(' AND ') || '1 = 1';
    let today = 'p.scheduledDate = :today';
    let overdue = `(p.scheduledDate < :today OR
        (p.scheduledDate = :today AND p.scheduledTime IS NOT NULL AND p.scheduledTime < :nowTime))`;
    let upcoming = 'p.scheduledDate > :today';
    if (scope.beatZones?.length) {
      const branches = scope.beatZones.map((zone) => ({
        ...zone,
        selector: `b.timeZone = ${sequelize.escape(zone.timeZone)}`,
      }));
      const combine = (manual: string, generated: (zone: typeof branches[number]) => string) =>
        `((p.beatPlanId IS NULL AND (${manual})) OR ${branches.map((zone) =>
          `(${zone.selector} AND (${generated(zone)}))`
        ).join(' OR ')})`;
      range = combine(range, (zone) => [
        zone.startUnix === null ? null : `p.scheduledDate >= ${sequelize.escape(zone.startUnix)}`,
        zone.endUnix === null ? null : `p.scheduledDate < ${sequelize.escape(zone.endUnix)}`,
      ].filter(Boolean).join(' AND ') || '1 = 1');
      today = combine(today, (zone) => `p.scheduledDate = ${sequelize.escape(zone.today)}`);
      overdue = combine(overdue, (zone) => `(p.scheduledDate < ${sequelize.escape(zone.today)} OR
        (p.scheduledDate = ${sequelize.escape(zone.today)} AND p.scheduledTime IS NOT NULL AND p.scheduledTime ${zone.includeEqual ? '<' : '<='} ${sequelize.escape(zone.nowTime)}))`);
      upcoming = combine(upcoming, (zone) => `p.scheduledDate > ${sequelize.escape(zone.today)}`);
    }
    const counts = {
      planned: "p.status != 'CANCELLED'",
      cancelled: "p.status = 'CANCELLED'",
      completed: "p.status = 'COMPLETED'",
      inProgress: "p.status = 'IN_PROGRESS'",
      pending: "p.status = 'SCHEDULED'",
      overdue: `p.status IN ('SCHEDULED', 'IN_PROGRESS') AND ${overdue}`,
      upcoming: `p.status = 'SCHEDULED' AND ${upcoming}`,
    };
    const todayCounts = {
      todayPlanned: '1 = 1',
      todayCancelled: counts.cancelled,
      todayCompleted: counts.completed,
      todayInProgress: counts.inProgress,
      todayPending: counts.pending,
    };
    const aggregate = (conditions: Record<string, string>, dateCondition: string) =>
      Object.entries(conditions).map(([name, condition]) =>
        `SUM(CASE WHEN (${dateCondition}) AND (${condition}) THEN 1 ELSE 0 END) AS ${name}`
      ).join(',\n');
    const conditions = [
      'p.hostId = :hostId',
      'p.isDeleted = 0',
      '(u.id IS NULL OR u.isDeleted = 0)',
      "p.status IN ('SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED')",
      `((${range}) OR (${today}))`,
    ];
    if (scope.userId !== null) conditions.push('p.assignedUserId = :userId');
    if (scope.customerId !== null) conditions.push('p.customerId = :customerId');
    if (scope.allowedUserIds !== null) {
      conditions.push(scope.allowedUserIds.length ? 'p.assignedUserId IN (:allowedUserIds)' : '1 = 0');
    }
    if (scope.teamId !== null) {
      conditions.push(`EXISTS (
        SELECT 1 FROM wd_team_members tm
        INNER JOIN wd_teams t ON t.id = tm.teamId AND t.hostId = :hostId
          AND t.isDeleted = 0 AND t.isEnabled = 1
        WHERE tm.hostId = :hostId AND tm.teamId = :teamId
          AND tm.userId = p.assignedUserId AND tm.isEnabled = 1
      )`);
    }

    return sequelize.query<VisitDashboardAggregate>(`
      SELECT p.assignedUserId AS userId, u.name AS employeeName,
        u.profileImageUrl AS profileImage,
        ${aggregate(counts, range)},
        ${aggregate(todayCounts, today)}
      FROM wd_customer_visit_plans p
      ${scope.beatZones?.length ? 'LEFT JOIN wd_beat_plans b ON b.id = p.beatPlanId AND b.hostId = p.hostId' : ''}
      LEFT JOIN wd_users u ON u.id = p.assignedUserId AND u.hostId = :hostId
      WHERE ${conditions.join('\nAND ')}
      GROUP BY p.assignedUserId, u.name, u.profileImageUrl
      ORDER BY u.name ASC, p.assignedUserId ASC
    `, { replacements: { ...scope }, type: QueryTypes.SELECT });
  }

  async findRescheduleOperation(hostId: number, userId: number, keyHash: string, transaction?: Transaction) {
    return VisitPlanRescheduleOperation.findOne({
      where: { hostId, userId, keyHash },
      attributes: ['visitId', 'requestHash', 'result'],
      transaction,
      lock: transaction ? transaction.LOCK.UPDATE : undefined,
      raw: true,
    });
  }

  async createRescheduleOperation(
    payload: VisitPlanRescheduleOperationCreationAttributes,
    transaction: Transaction
  ) {
    await VisitPlanRescheduleOperation.create(payload, { transaction });
  }

  async resolveCustomer(
    hostId: number,
    customerId: number,
    transaction?: Transaction
  ): Promise<typeof Customer.prototype | null> {
    return Customer.findOne({
      where: { id: customerId, hostId, isDeleted: 0 },
      transaction,
    });
  }

  async findCustomersByLocalId(hostId: number, localId: string, transaction?: Transaction) {
    return Customer.findAll({
      where: { hostId, localId, isDeleted: 0 },
      limit: 2,
      transaction,
    });
  }

  async findUser(hostId: number, userId: number, transaction?: Transaction, requireFieldAppUser = true) {
    return User.findOne({
      where: {
        id: userId,
        hostId,
        isDeleted: 0,
        accountStatus: 'ACTIVE',
        ...(requireFieldAppUser ? { isFieldAppUser: 1 } : {}),
      },
      transaction,
    });
  }

  async findCustomerAssignments(hostId: number, customerId: number, transaction?: Transaction, lock = false) {
    return CustomerUserAssignment.findAll({
      where: { hostId, customerId, isDeleted: 0 },
      attributes: ['userId'],
      transaction,
      lock: transaction && lock ? transaction.LOCK.UPDATE : undefined,
      raw: true,
    });
  }

  async findById(hostId: number, visitId: number, transaction?: Transaction, lock = false) {
    return VisitPlan.findOne({
      where: { id: visitId, hostId, isDeleted: 0 },
      transaction,
      lock: transaction && lock ? transaction.LOCK.UPDATE : undefined,
    });
  }

  async findIdempotent(hostId: number, idempotencyKey: string, transaction?: Transaction) {
    return VisitPlan.findOne({
      where: { hostId, idempotencyKey },
      transaction,
    });
  }

  async findDuplicate(
    hostId: number,
    customerId: number,
    scheduledDate: number,
    excludeVisitId?: number,
    transaction?: Transaction
  ) {
    return VisitPlan.findOne({
      where: {
        hostId,
        customerId,
        scheduledDate,
        status: { [Op.in]: ['SCHEDULED', 'IN_PROGRESS'] },
        isDeleted: 0,
        ...(excludeVisitId ? { id: { [Op.ne]: excludeVisitId } } : {}),
      },
      transaction,
    });
  }

  async create(payload: Record<string, unknown>, transaction: Transaction) {
    return VisitPlan.create(payload as any, { transaction });
  }

  async historyCreate(payload: Record<string, unknown>, transaction: Transaction) {
    return VisitPlanHistory.create(payload as any, { transaction });
  }

  async updateVisit(
    visit: typeof VisitPlan.prototype,
    payload: Record<string, unknown>,
    transaction: Transaction
  ) {
    return visit.update(payload as any, { transaction });
  }

  async findAndCount(
    hostId: number,
    where: Record<string, unknown>,
    page: number,
    limit: number,
    order: unknown[][],
    includeCustomer = true,
    includeCreator = false
  ) {
    const include: unknown[] = [
      {
        model: BeatPlan,
        as: 'beatPlan',
        attributes: includeCreator ? ['timeZone', 'name'] : ['timeZone'],
        required: false,
        where: { hostId },
      },
      {
        model: User,
        as: 'assignedUser',
        attributes: ['id', 'name', 'employeeCode'],
        required: true,
        where: { hostId, isDeleted: 0 },
      },
    ];
    if (includeCreator) {
      include.push({
        model: User,
        as: 'creator',
        attributes: ['name'],
        required: false,
        where: { hostId },
      });
    }
    if (includeCustomer) {
      include.unshift({
        model: Customer,
        as: 'customer',
        attributes: ['id', 'localId', 'customerName', 'customerCode', 'mobile'],
        required: true,
        where: { hostId, isDeleted: 0 },
      });
    }
    const options: FindAndCountOptions<any> = {
      where: { hostId, isDeleted: 0, ...where } as WhereOptions<any>,
      include: include as any,
      limit,
      offset: (page - 1) * limit,
      order: order as any,
      distinct: true,
    };
    return VisitPlan.findAndCountAll(options);
  }

  async findOverdue(
    hostId: number,
    userId: number,
    isAdmin: boolean,
    isFieldOfficer: boolean,
    page: number,
    limit: number,
    where: Record<string, unknown>,
    order: unknown[][],
    transaction?: Transaction
  ) {
    const scopedWhere: Record<string, unknown> = {
      hostId,
      isDeleted: 0,
      status: { [Op.in]: ['SCHEDULED', 'IN_PROGRESS'] },
      ...where,
    };
    if (!isAdmin && isFieldOfficer) {
      scopedWhere.assignedUserId = userId;
    }
    return this.findAndCount(hostId, scopedWhere, page, limit, order);
  }

  async getHistory(hostId: number, visitId: number) {
    return VisitPlanHistory.findAll({
      where: { hostId, visitId, isDeleted: 0 },
      order: [['eventAt', 'ASC'], ['id', 'ASC']],
    });
  }

  async getHistoryForVisitIds(hostId: number, visitIds: number[]) {
    if (!visitIds.length) return [];
    return VisitPlanHistory.findAll({
      where: {
        hostId,
        visitId: { [Op.in]: visitIds },
        isDeleted: 0,
      },
      order: [['visitId', 'ASC'], ['eventAt', 'ASC'], ['id', 'ASC']],
    });
  }

  async findEligibleForCheckIn(
    hostId: number,
    customerId: number,
    assignedUserId: number,
    dates: { timeZone: string | null; scheduledDate: number }[],
    transaction?: Transaction
  ) {
    return VisitPlan.findAll({
      where: {
        hostId,
        customerId,
        assignedUserId,
        [Op.or]: dates.map(({ timeZone, scheduledDate }) => ({
          scheduledDate,
          beatPlanId: timeZone === null ? null : {
            [Op.in]: sequelize.literal(`(SELECT id FROM wd_beat_plans WHERE hostId = ${sequelize.escape(hostId)} AND timeZone = ${sequelize.escape(timeZone)})`),
          },
        })),
        status: 'SCHEDULED',
        isDeleted: 0,
      },
      limit: 2,
      transaction,
      lock: transaction ? transaction.LOCK.UPDATE : undefined,
    });
  }

  async findCheckInVisit(hostId: number, userId: number, visitId: number, transaction?: Transaction) {
    return Visit.findOne({
      where: { id: visitId, hostId, userId, isDeleted: 0 },
      transaction,
    });
  }

  async findCheckInLinkedPlan(hostId: number, visitId: number, transaction?: Transaction) {
    return VisitPlan.findOne({
      where: { hostId, checkInVisitId: visitId, isDeleted: 0 },
      transaction,
      lock: transaction ? transaction.LOCK.UPDATE : undefined,
    });
  }
}

export default new VisitPlanRepository();
