import { Op, QueryTypes, Transaction, WhereOptions } from 'sequelize';
import {
  Area,
  BeatPlan,
  BeatPlanArea,
  BeatPlanCustomer,
  BeatPlanSchedule,
  BeatPlanScheduleRevision,
  Customer,
  User,
  sequelize,
} from '../../../models';
import type { BeatPlanAttributes } from '../../../models/schemas/BeatPlan';
import { applyUserAccessScope, type UserAccessScope } from '../../../shared/utils/user-access-scope.util';
import type BeatPlanModel from '../../../models/schemas/BeatPlan';
import type { BeatPlanScheduleAttributes } from '../../../models/schemas/BeatPlanSchedule';
import type { BeatPlanScheduleRevisionAttributes } from '../../../models/schemas/BeatPlanScheduleRevision';
import type {
  ApplicableBeatPlanRow,
  AreaPolygonRow,
  AreaRadiusRow,
  CustomerRow,
  CustomerVisitStatusRow,
  LastOrderRow,
  LastVisitRow,
  ScheduleAreaMembershipRow,
  ScheduleMembershipRow,
  VisitFeedbackRow,
} from '../types/applicable-beat-plan.types';

export class BeatPlanRepository {
  transaction<T>(work: (transaction: Transaction) => Promise<T>): Promise<T> {
    return sequelize.transaction(work);
  }

  findPlan(
    hostId: number,
    id: number,
    assignedUserId?: number,
    transaction?: Transaction,
    userAccess?: UserAccessScope
  ) {
    const where = {
      hostId,
      id,
      isDeleted: 0,
      ...(assignedUserId === undefined ? {} : { assignedUserId }),
    };
    return BeatPlan.findOne({
      where: userAccess ? applyUserAccessScope(where, userAccess, 'assignedUserId') : where,
      transaction,
      lock: transaction ? transaction.LOCK.UPDATE : undefined,
    });
  }

  listPlans(hostId: number, filters: WhereOptions<BeatPlanModel>, page: number, limit: number) {
    return BeatPlan.findAndCountAll({
      where: { ...filters, hostId, isDeleted: 0 },
      order: [['id', 'DESC']],
      limit,
      offset: (page - 1) * limit,
    });
  }

  scheduleCounts(hostId: number, planIds: number[]) {
    return sequelize.query<{ beatPlanId: number | string; scheduleCount: number | string }>(
      `
      SELECT beatPlanId, COUNT(*) AS scheduleCount
      FROM wd_beat_plan_schedules
      WHERE hostId = :hostId AND beatPlanId IN (:planIds) AND isDeleted = 0
      GROUP BY beatPlanId
    `,
      { replacements: { hostId, planIds }, type: QueryTypes.SELECT }
    );
  }

  userNames(hostId: number, ids: number[], transaction?: Transaction) {
    return User.findAll({
      attributes: ['id', 'name'],
      where: { hostId, id: { [Op.in]: ids } },
      transaction,
    });
  }

  createPlan(
    data: Omit<BeatPlanAttributes, 'id' | 'status' | 'isEnabled' | 'isDeleted'>,
    transaction: Transaction
  ) {
    return BeatPlan.create(data, { transaction });
  }

  findUser(hostId: number, id: number, transaction: Transaction) {
    return User.findOne({
      where: { hostId, id, isDeleted: 0 },
      attributes: ['id'],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
  }

  findCustomers(hostId: number, ids: number[], transaction: Transaction) {
    return Customer.findAll({
      where: { hostId, id: { [Op.in]: ids }, isDeleted: 0 },
      attributes: ['id'],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
  }

  findAreas(hostId: number, ids: number[], transaction: Transaction) {
    return Area.findAll({
      where: { hostId, id: { [Op.in]: ids }, isEnabled: 1, isDeleted: 0 },
      attributes: ['id'],
      order: [['id', 'ASC']],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
  }

  activeAreaMemberships(hostId: number, beatPlanId: number, transaction: Transaction) {
    return BeatPlanArea.findAll({
      where: { hostId, beatPlanId, isDeleted: 0 },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
  }

  areaMemberships(
    hostId: number,
    beatPlanId: number,
    scheduleId: number,
    transaction: Transaction
  ) {
    return BeatPlanArea.findAll({
      where: { hostId, beatPlanId, scheduleId, isDeleted: 0 },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
  }

  async createAreaMemberships(
    hostId: number,
    beatPlanId: number,
    scheduleId: number,
    ids: number[],
    now: number,
    transaction: Transaction
  ) {
    const existing = await BeatPlanArea.findAll({
      where: { hostId, beatPlanId, scheduleId, areaId: { [Op.in]: ids } },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    const existingIds = new Set(existing.map((item) => Number(item.areaId)));
    const restored = existing.filter((item) => Number(item.isDeleted) !== 0);
    if (restored.length) {
      await BeatPlanArea.update(
        { isDeleted: 0, deletedAt: null, updatedAt: now },
        {
          where: {
            hostId,
            beatPlanId,
            scheduleId,
            id: { [Op.in]: restored.map((item) => item.id) },
          },
          transaction,
        }
      );
    }
    const added = ids.filter((areaId) => !existingIds.has(areaId));
    if (added.length) {
      await BeatPlanArea.bulkCreate(
        added.map((areaId) => ({
          hostId,
          beatPlanId,
          scheduleId,
          areaId,
          createdAt: now,
          updatedAt: now,
        })),
        { transaction, validate: true }
      );
    }
    return BeatPlanArea.findAll({
      where: { hostId, beatPlanId, scheduleId, areaId: { [Op.in]: ids }, isDeleted: 0 },
      order: [['id', 'ASC']],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
  }

  listAreas(
    hostId: number,
    beatPlanId: number,
    scheduleId: number,
    page: number,
    limit: number,
    transaction: Transaction
  ) {
    return BeatPlanArea.findAndCountAll({
      where: { hostId, beatPlanId, scheduleId, isDeleted: 0 },
      include: [
        {
          model: Area,
          as: 'area',
          required: true,
          where: { hostId },
          attributes: ['id', 'name', 'isEnabled'],
        },
      ],
      order: [['id', 'ASC']],
      limit,
      offset: (page - 1) * limit,
      transaction,
    });
  }

  scheduleAreas(hostId: number, beatPlanId: number, transaction: Transaction) {
    return sequelize.query<{
      scheduleId: number | string;
      id: number | string;
      name: string;
      isEnabled: number;
    }>(
      `
      SELECT mapping.scheduleId, area.id, area.name, area.isEnabled
      FROM wd_beat_plan_areas AS mapping
      INNER JOIN wd_areas AS area ON area.hostId = mapping.hostId AND area.id = mapping.areaId
      WHERE mapping.hostId = :hostId AND mapping.beatPlanId = :beatPlanId AND mapping.isDeleted = 0
      ORDER BY mapping.scheduleId, mapping.id
    `,
      { replacements: { hostId, beatPlanId }, type: QueryTypes.SELECT, transaction }
    );
  }

  planAreas(hostId: number, planIds: number[], transaction?: Transaction) {
    return sequelize.query<{
      beatPlanId: number | string;
      id: number | string;
      name: string;
      isEnabled: number;
    }>(
      `
      SELECT DISTINCT mapping.beatPlanId, area.id, area.name, area.isEnabled
      FROM wd_beat_plan_areas AS mapping
      INNER JOIN wd_areas AS area ON area.hostId = mapping.hostId AND area.id = mapping.areaId
      INNER JOIN wd_beat_plan_schedules AS schedule ON schedule.hostId = mapping.hostId
        AND schedule.beatPlanId = mapping.beatPlanId AND schedule.id = mapping.scheduleId AND schedule.isDeleted = 0
      WHERE mapping.hostId = :hostId AND mapping.beatPlanId IN (:planIds) AND mapping.isDeleted = 0
      ORDER BY mapping.beatPlanId, area.id
    `,
      { replacements: { hostId, planIds }, type: QueryTypes.SELECT, transaction }
    );
  }

  planCustomers(hostId: number, planIds: number[], transaction?: Transaction) {
    return sequelize.query<{
      beatPlanId: number | string;
      id: number | string;
      customerName: string | null;
    }>(
      `
      SELECT DISTINCT membership.beatPlanId, customer.id, customer.customerName
      FROM wd_beat_plan_customers AS membership
      INNER JOIN wd_beat_plan_schedules AS schedule
        ON schedule.hostId = membership.hostId AND schedule.beatPlanId = membership.beatPlanId
        AND schedule.id = membership.scheduleId AND schedule.isDeleted = 0
      INNER JOIN wd_customers AS customer
        ON customer.hostId = membership.hostId AND customer.id = membership.customerId AND customer.isDeleted = 0
      WHERE membership.hostId = :hostId AND membership.beatPlanId IN (:planIds)
        AND membership.isEnabled = 1 AND membership.isDeleted = 0
      ORDER BY membership.beatPlanId, customer.id
    `,
      { replacements: { hostId, planIds }, type: QueryTypes.SELECT, transaction }
    );
  }

  findSchedule(hostId: number, beatPlanId: number, id: number, transaction?: Transaction) {
    return BeatPlanSchedule.findOne({
      where: { hostId, beatPlanId, id, isDeleted: 0 },
      transaction,
      lock: transaction ? transaction.LOCK.UPDATE : undefined,
    });
  }

  listSchedules(hostId: number, beatPlanId: number, transaction?: Transaction) {
    return BeatPlanSchedule.findAll({
      where: { hostId, beatPlanId, isDeleted: 0 },
      include: [
        {
          model: BeatPlanScheduleRevision,
          as: 'revisions',
          required: false,
          where: { hostId, beatPlanId, isDeleted: 0 },
        },
      ],
      order: [
        ['id', 'ASC'],
        [{ model: BeatPlanScheduleRevision, as: 'revisions' }, 'effectiveDate', 'ASC'],
        [{ model: BeatPlanScheduleRevision, as: 'revisions' }, 'id', 'ASC'],
      ],
      transaction,
    });
  }

  createSchedule(
    data: Omit<BeatPlanScheduleAttributes, 'id' | 'isEnabled' | 'isDeleted'>,
    transaction: Transaction
  ) {
    return BeatPlanSchedule.create(data, { transaction });
  }

  revisionAt(
    hostId: number,
    beatPlanId: number,
    scheduleId: number,
    date: number,
    transaction: Transaction
  ) {
    return BeatPlanScheduleRevision.findOne({
      where: { hostId, beatPlanId, scheduleId, isDeleted: 0, effectiveDate: { [Op.lte]: date } },
      order: [
        ['effectiveDate', 'DESC'],
        ['id', 'DESC'],
      ],
      transaction,
    });
  }

  createRevision(
    data: Omit<BeatPlanScheduleRevisionAttributes, 'id' | 'isDeleted'>,
    transaction: Transaction
  ) {
    return BeatPlanScheduleRevision.create(data, { transaction });
  }

  activeMemberships(hostId: number, beatPlanId: number, transaction: Transaction) {
    return BeatPlanCustomer.findAll({
      where: { hostId, beatPlanId, isEnabled: 1, isDeleted: 0 },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
  }

  memberships(hostId: number, beatPlanId: number, scheduleId: number, transaction: Transaction) {
    return BeatPlanCustomer.findAll({
      where: { hostId, beatPlanId, scheduleId, isEnabled: 1, isDeleted: 0 },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
  }

  createMemberships(
    hostId: number,
    beatPlanId: number,
    scheduleId: number,
    ids: number[],
    now: number,
    transaction: Transaction
  ) {
    return BeatPlanCustomer.bulkCreate(
      ids.map((customerId) => ({
        hostId,
        beatPlanId,
        scheduleId,
        customerId,
        createdAt: now,
        updatedAt: now,
      })),
      { transaction, validate: true }
    );
  }

  listCustomers(
    hostId: number,
    beatPlanId: number,
    scheduleId: number,
    page: number,
    limit: number,
    transaction?: Transaction
  ) {
    return BeatPlanCustomer.findAndCountAll({
      where: { hostId, beatPlanId, scheduleId, isEnabled: 1, isDeleted: 0 },
      include: [
        {
          model: Customer,
          as: 'customer',
          required: true,
          where: { hostId, isDeleted: 0 },
          attributes: ['id', 'customerName', 'customerCode', 'localId', 'mobile'],
        },
      ],
      order: [['id', 'ASC']],
      limit,
      offset: (page - 1) * limit,
      transaction,
    });
  }

  scheduleCustomers(hostId: number, beatPlanId: number, transaction: Transaction) {
    return sequelize.query<{
      scheduleId: number | string;
      id: number | string;
      customerName: string | null;
    }>(
      `
      SELECT membership.scheduleId, customer.id, customer.customerName
      FROM wd_beat_plan_customers AS membership
      INNER JOIN wd_customers AS customer
        ON customer.id = membership.customerId AND customer.hostId = :hostId AND customer.isDeleted = 0
      WHERE membership.hostId = :hostId AND membership.beatPlanId = :beatPlanId
        AND membership.isEnabled = 1 AND membership.isDeleted = 0
      ORDER BY membership.scheduleId, membership.id
    `,
      { replacements: { hostId, beatPlanId }, type: QueryTypes.SELECT, transaction }
    );
  }

  applicablePlans(hostId: number, userId: number) {
    return sequelize.query<ApplicableBeatPlanRow>(
      `
      SELECT
        plan.id AS beatPlanId,
        plan.name AS beatPlanName,
        plan.assignedUserId,
        plan.selectionType,
        plan.timeZone,
        schedule.id AS scheduleId,
        schedule.recurrenceType,
        schedule.dayOfWeek,
        schedule.intervalDays,
        schedule.startDate,
        schedule.endDate,
        schedule.scheduledTime
      FROM wd_beat_plans AS plan
      INNER JOIN wd_beat_plan_schedules AS schedule
        ON schedule.hostId = plan.hostId
        AND schedule.beatPlanId = plan.id
        AND schedule.isEnabled = 1
        AND schedule.isDeleted = 0
      WHERE plan.hostId = :hostId
        AND plan.assignedUserId = :userId
        AND plan.status = 'ACTIVE'
        AND plan.isEnabled = 1
        AND plan.isDeleted = 0
      ORDER BY plan.id ASC, schedule.id ASC
    `,
      { replacements: { hostId, userId }, type: QueryTypes.SELECT }
    );
  }

  applicablePlanTimeZones(hostId: number, userId: number) {
    return sequelize.query<{ timeZone: string }>(
      `
      SELECT DISTINCT plan.timeZone
      FROM wd_beat_plans AS plan
      WHERE plan.hostId = :hostId
        AND plan.assignedUserId = :userId
        AND plan.status = 'ACTIVE'
        AND plan.isEnabled = 1
        AND plan.isDeleted = 0
    `,
      { replacements: { hostId, userId }, type: QueryTypes.SELECT }
    );
  }

  scheduleRevisions(hostId: number, scheduleIds: number[]) {
    if (scheduleIds.length === 0) return Promise.resolve([]);
    return BeatPlanScheduleRevision.findAll({
      where: { hostId, scheduleId: { [Op.in]: scheduleIds }, isDeleted: 0 },
      attributes: [
        'id',
        'hostId',
        'beatPlanId',
        'scheduleId',
        'effectiveDate',
        'recurrenceType',
        'dayOfWeek',
        'intervalDays',
        'endDate',
        'scheduledTime',
      ],
      order: [
        ['scheduleId', 'ASC'],
        ['effectiveDate', 'ASC'],
        ['id', 'ASC'],
      ],
    });
  }

  scheduleCustomerMemberships(hostId: number, scheduleIds: number[]) {
    if (scheduleIds.length === 0) return Promise.resolve([] as ScheduleMembershipRow[]);
    return sequelize.query<ScheduleMembershipRow>(
      `
      SELECT membership.scheduleId, membership.customerId
      FROM wd_beat_plan_customers AS membership
      INNER JOIN wd_customers AS customer
        ON customer.hostId = membership.hostId
        AND customer.id = membership.customerId
        AND customer.isDeleted = 0
      WHERE membership.hostId = :hostId
        AND membership.scheduleId IN (:scheduleIds)
        AND membership.isEnabled = 1
        AND membership.isDeleted = 0
      ORDER BY membership.scheduleId ASC, membership.customerId ASC
    `,
      { replacements: { hostId, scheduleIds }, type: QueryTypes.SELECT }
    );
  }

  scheduleAreaMemberships(hostId: number, scheduleIds: number[]) {
    if (scheduleIds.length === 0) return Promise.resolve([] as ScheduleAreaMembershipRow[]);
    return sequelize.query<ScheduleAreaMembershipRow>(
      `
      SELECT mapping.scheduleId, mapping.areaId, area.name AS areaName
      FROM wd_beat_plan_areas AS mapping
      INNER JOIN wd_areas AS area
        ON area.hostId = mapping.hostId
        AND area.id = mapping.areaId
        AND area.isEnabled = 1
        AND area.isDeleted = 0
      WHERE mapping.hostId = :hostId
        AND mapping.scheduleId IN (:scheduleIds)
        AND mapping.isDeleted = 0
      ORDER BY mapping.scheduleId ASC, mapping.areaId ASC
    `,
      { replacements: { hostId, scheduleIds }, type: QueryTypes.SELECT }
    );
  }

  scheduleAreasWithPolygons(hostId: number, areaIds: number[]) {
    if (areaIds.length === 0) return Promise.resolve([] as AreaPolygonRow[]);
    return sequelize.query<AreaPolygonRow>(
      `
      SELECT polygon.id, polygon.areaId, polygon.coordinates, polygon.sequence
      FROM wd_area_polygons AS polygon
      INNER JOIN wd_areas AS area
        ON area.hostId = polygon.hostId
        AND area.id = polygon.areaId
        AND area.isEnabled = 1
        AND area.isDeleted = 0
        AND area.boundaryType = 'POLYGON'
      WHERE polygon.hostId = :hostId
        AND polygon.areaId IN (:areaIds)
        AND polygon.isDeleted = 0
      ORDER BY polygon.areaId ASC, polygon.sequence ASC, polygon.id ASC
    `,
      { replacements: { hostId, areaIds }, type: QueryTypes.SELECT }
    );
  }

  scheduleRadiusAreas(hostId: number, areaIds: number[]) {
    if (areaIds.length === 0) return Promise.resolve([] as AreaRadiusRow[]);
    return sequelize.query<AreaRadiusRow>(
      `SELECT id, latitude, longitude, radiusMeters
       FROM wd_areas
       WHERE hostId = :hostId AND id IN (:areaIds)
         AND isEnabled = 1 AND isDeleted = 0 AND boundaryType = 'RADIUS'`,
      { replacements: { hostId, areaIds }, type: QueryTypes.SELECT }
    );
  }

  eligibleCustomers(hostId: number, userId: number, customerIds: number[], areaIds: number[]) {
    if (customerIds.length === 0 && areaIds.length === 0)
      return Promise.resolve([] as CustomerRow[]);
    return sequelize.query<CustomerRow>(
      `
      SELECT
        customer.id,
        customer.customerName,
        customer.customerCode,
        customer.contactPerson,
        customer.mobile,
        customer.alternateMobile,
        customer.email,
        customer.addressLine1,
        customer.addressLine2,
        customer.city,
        customer.stateName,
        customer.postalCode,
        customer.countryName,
        customer.areaId,
        customer.latitude,
        customer.longitude
      FROM wd_customers AS customer
      WHERE customer.hostId = :hostId
        AND customer.isDeleted = 0
        AND (
          (:customerIdsPresent = 1 AND customer.id IN (:customerIds))
          OR (:areaIdsPresent = 1 AND (
            customer.areaId IN (:areaIds)
            OR (customer.areaId IS NULL AND customer.latitude IS NOT NULL AND customer.longitude IS NOT NULL)
          ))
        )
        AND (
          NOT EXISTS (
            SELECT 1 FROM wd_customer_user_assignments AS anyAssignment
            WHERE anyAssignment.hostId = customer.hostId
              AND anyAssignment.customerId = customer.id
              AND anyAssignment.isDeleted = 0
          )
          OR EXISTS (
            SELECT 1 FROM wd_customer_user_assignments AS employeeAssignment
            WHERE employeeAssignment.hostId = customer.hostId
              AND employeeAssignment.customerId = customer.id
              AND employeeAssignment.isDeleted = 0
              AND employeeAssignment.userId = :userId
          )
        )
      ORDER BY customer.id ASC
    `,
      {
        replacements: {
          hostId,
          userId,
          customerIds: customerIds.length ? customerIds : [-1],
          areaIds: areaIds.length ? areaIds : [-1],
          customerIdsPresent: customerIds.length ? 1 : 0,
          areaIdsPresent: areaIds.length ? 1 : 0,
        },
        type: QueryTypes.SELECT,
        //logging: console.log,
      }
    );
  }

  latestOrders(hostId: number, customerIds: number[]) {
    if (customerIds.length === 0) return Promise.resolve([] as LastOrderRow[]);
    return sequelize.query<LastOrderRow>(
      `
      WITH rankedOrders AS (
        SELECT
          orders.customerId,
          orders.id AS orderId,
          orders.orderNumber,
          orders.orderTime,
          orders.totalAmount,
          orders.userId,
          orderUser.name AS userName,
          ROW_NUMBER() OVER (
            PARTITION BY orders.customerId
            ORDER BY orders.orderTime DESC, orders.id DESC
          ) AS rowNumber
        FROM wd_orders AS orders
        LEFT JOIN wd_users AS orderUser
          ON orderUser.hostId = orders.hostId
          AND orderUser.id = orders.userId
          AND orderUser.isDeleted = 0
        WHERE orders.hostId = :hostId
          AND orders.customerId IN (:customerIds)
          AND orders.isDeleted = 0
          AND orders.isRevised = 0
      )
      SELECT customerId, orderId, orderNumber, orderTime, totalAmount, userId, userName
      FROM rankedOrders
      WHERE rowNumber = 1
    `,
      { replacements: { hostId, customerIds }, type: QueryTypes.SELECT }
    );
  }

  latestVisits(hostId: number, customerIds: number[]) {
    if (customerIds.length === 0) return Promise.resolve([] as LastVisitRow[]);
    return sequelize.query<LastVisitRow>(
      `
      WITH rankedVisits AS (
        SELECT
          visit.customerId,
          visit.id AS visitId,
          visit.checkInTime,
          visit.remarks,
          visit.userId,
          visitUser.name AS userName,
          visitPlan.status,
          ROW_NUMBER() OVER (
            PARTITION BY visit.customerId
            ORDER BY visit.checkInTime DESC, visit.id DESC
          ) AS rowNumber
        FROM wd_visits AS visit
        LEFT JOIN wd_users AS visitUser
          ON visitUser.hostId = visit.hostId
          AND visitUser.id = visit.userId
          AND visitUser.isDeleted = 0
        LEFT JOIN wd_customer_visit_plans AS visitPlan
          ON visitPlan.hostId = visit.hostId
          AND visitPlan.checkInVisitId = visit.id
          AND visitPlan.isDeleted = 0
        WHERE visit.hostId = :hostId
          AND visit.customerId IN (:customerIds)
          AND visit.isDeleted = 0
      )
      SELECT customerId, visitId, checkInTime, remarks, status, userId, userName
      FROM rankedVisits
      WHERE rowNumber = 1
    `,
      { replacements: { hostId, customerIds }, type: QueryTypes.SELECT }
    );
  }

  customerVisitsForStatus(
    hostId: number,
    userId: number,
    customerIds: number[],
    start: number,
    end: number
  ) {
    if (customerIds.length === 0) return Promise.resolve([] as CustomerVisitStatusRow[]);
    return sequelize.query<CustomerVisitStatusRow>(
      `SELECT customerId, id AS visitId, checkInTime, checkOutTime, beatPlanId
       FROM wd_visits
       WHERE hostId = :hostId AND userId = :userId AND isDeleted = 0
         AND customerId IN (:customerIds) AND checkInTime >= :start AND checkInTime < :end
       ORDER BY checkInTime DESC, id DESC`,
      { replacements: { hostId, userId, customerIds, start, end }, type: QueryTypes.SELECT }
    );
  }

  latestVisitFeedbacks(hostId: number, visitIds: number[]) {
    if (visitIds.length === 0) return Promise.resolve([] as VisitFeedbackRow[]);
    return sequelize.query<VisitFeedbackRow>(
      `
      WITH rankedFeedback AS (
        SELECT
          feedback.visitId,
          feedback.id,
          feedback.message AS remarks,
          feedback.mediaUrl,
          ROW_NUMBER() OVER (
            PARTITION BY feedback.visitId
            ORDER BY feedback.feedbackTime DESC, feedback.id DESC
          ) AS rowNumber
        FROM wd_feedbacks AS feedback
        WHERE feedback.hostId = :hostId
          AND feedback.visitId IN (:visitIds)
          AND feedback.isDeleted = 0
      )
      SELECT visitId, id, remarks, mediaUrl
      FROM rankedFeedback
      WHERE rowNumber = 1
      ORDER BY visitId ASC
    `,
      { replacements: { hostId, visitIds }, type: QueryTypes.SELECT }
    );
  }

  async userTimeZone(hostId: number, userId: number): Promise<string | null> {
    const user = await User.findOne({
      where: { hostId, id: userId, isDeleted: 0 },
      attributes: ['timezone'],
      raw: true,
    });
    return user?.timezone ?? null;
  }
}

export default new BeatPlanRepository();
