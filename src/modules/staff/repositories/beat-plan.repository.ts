import { Op, QueryTypes, Transaction, WhereOptions } from 'sequelize';
import {
  Area, BeatPlan, BeatPlanArea, BeatPlanCustomer, BeatPlanSchedule,
  BeatPlanScheduleRevision, Customer, User, sequelize,
} from '../../../models';
import type { BeatPlanAttributes } from '../../../models/schemas/BeatPlan';
import type BeatPlanModel from '../../../models/schemas/BeatPlan';
import type { BeatPlanScheduleAttributes } from '../../../models/schemas/BeatPlanSchedule';
import type { BeatPlanScheduleRevisionAttributes } from '../../../models/schemas/BeatPlanScheduleRevision';

export class BeatPlanRepository {
  transaction<T>(work: (transaction: Transaction) => Promise<T>): Promise<T> {
    return sequelize.transaction(work);
  }

  findPlan(hostId: number, id: number, assignedUserId?: number, transaction?: Transaction) {
    return BeatPlan.findOne({
      where: { hostId, id, isDeleted: 0, ...(assignedUserId === undefined ? {} : { assignedUserId }) },
      transaction,
      lock: transaction ? transaction.LOCK.UPDATE : undefined,
    });
  }

  listPlans(hostId: number, filters: WhereOptions<BeatPlanModel>, page: number, limit: number) {
    return BeatPlan.findAndCountAll({
      where: { ...filters, hostId, isDeleted: 0 },
      order: [['id', 'DESC']], limit, offset: (page - 1) * limit,
    });
  }

  scheduleCounts(hostId: number, planIds: number[]) {
    return sequelize.query<{ beatPlanId: number | string; scheduleCount: number | string }>(`
      SELECT beatPlanId, COUNT(*) AS scheduleCount
      FROM wd_beat_plan_schedules
      WHERE hostId = :hostId AND beatPlanId IN (:planIds) AND isDeleted = 0
      GROUP BY beatPlanId
    `, { replacements: { hostId, planIds }, type: QueryTypes.SELECT });
  }

  userNames(hostId: number, ids: number[], transaction?: Transaction) {
    return User.findAll({
      attributes: ['id', 'name'],
      where: { hostId, id: { [Op.in]: ids } },
      transaction,
    });
  }

  createPlan(data: Omit<BeatPlanAttributes, 'id' | 'status' | 'isEnabled' | 'isDeleted'>, transaction: Transaction) {
    return BeatPlan.create(data, { transaction });
  }

  findUser(hostId: number, id: number, transaction: Transaction) {
    return User.findOne({ where: { hostId, id, isDeleted: 0 }, attributes: ['id'], transaction, lock: transaction.LOCK.UPDATE });
  }

  findCustomers(hostId: number, ids: number[], transaction: Transaction) {
    return Customer.findAll({
      where: { hostId, id: { [Op.in]: ids }, isDeleted: 0 },
      attributes: ['id'], transaction, lock: transaction.LOCK.UPDATE,
    });
  }

  findAreas(hostId: number, ids: number[], transaction: Transaction) {
    return Area.findAll({
      where: { hostId, id: { [Op.in]: ids }, isEnabled: 1, isDeleted: 0 },
      attributes: ['id'], order: [['id', 'ASC']], transaction, lock: transaction.LOCK.UPDATE,
    });
  }

  activeAreaMemberships(hostId: number, beatPlanId: number, transaction: Transaction) {
    return BeatPlanArea.findAll({
      where: { hostId, beatPlanId, isDeleted: 0 }, transaction, lock: transaction.LOCK.UPDATE,
    });
  }

  areaMemberships(hostId: number, beatPlanId: number, scheduleId: number, transaction: Transaction) {
    return BeatPlanArea.findAll({
      where: { hostId, beatPlanId, scheduleId, isDeleted: 0 }, transaction, lock: transaction.LOCK.UPDATE,
    });
  }

  async createAreaMemberships(hostId: number, beatPlanId: number, scheduleId: number, ids: number[], now: number, transaction: Transaction) {
    const existing = await BeatPlanArea.findAll({
      where: { hostId, beatPlanId, scheduleId, areaId: { [Op.in]: ids } },
      transaction, lock: transaction.LOCK.UPDATE,
    });
    const existingIds = new Set(existing.map((item) => Number(item.areaId)));
    const restored = existing.filter((item) => Number(item.isDeleted) !== 0);
    if (restored.length) {
      await BeatPlanArea.update({ isDeleted: 0, deletedAt: null, updatedAt: now }, {
        where: { hostId, beatPlanId, scheduleId, id: { [Op.in]: restored.map((item) => item.id) } }, transaction,
      });
    }
    const added = ids.filter((areaId) => !existingIds.has(areaId));
    if (added.length) {
      await BeatPlanArea.bulkCreate(added.map((areaId) => ({
        hostId, beatPlanId, scheduleId, areaId, createdAt: now, updatedAt: now,
      })), { transaction, validate: true });
    }
    return BeatPlanArea.findAll({
      where: { hostId, beatPlanId, scheduleId, areaId: { [Op.in]: ids }, isDeleted: 0 },
      order: [['id', 'ASC']], transaction, lock: transaction.LOCK.UPDATE,
    });
  }

  listAreas(hostId: number, beatPlanId: number, scheduleId: number, page: number, limit: number, transaction: Transaction) {
    return BeatPlanArea.findAndCountAll({
      where: { hostId, beatPlanId, scheduleId, isDeleted: 0 },
      include: [{ model: Area, as: 'area', required: true,
        where: { hostId }, attributes: ['id', 'name', 'isEnabled'] }],
      order: [['id', 'ASC']], limit, offset: (page - 1) * limit, transaction,
    });
  }

  scheduleAreas(hostId: number, beatPlanId: number, transaction: Transaction) {
    return sequelize.query<{ scheduleId: number | string; id: number | string; name: string; isEnabled: number }>(`
      SELECT mapping.scheduleId, area.id, area.name, area.isEnabled
      FROM wd_beat_plan_areas AS mapping
      INNER JOIN wd_areas AS area ON area.hostId = mapping.hostId AND area.id = mapping.areaId
      WHERE mapping.hostId = :hostId AND mapping.beatPlanId = :beatPlanId AND mapping.isDeleted = 0
      ORDER BY mapping.scheduleId, mapping.id
    `, { replacements: { hostId, beatPlanId }, type: QueryTypes.SELECT, transaction });
  }

  planAreas(hostId: number, planIds: number[], transaction?: Transaction) {
    return sequelize.query<{ beatPlanId: number | string; id: number | string; name: string; isEnabled: number }>(`
      SELECT DISTINCT mapping.beatPlanId, area.id, area.name, area.isEnabled
      FROM wd_beat_plan_areas AS mapping
      INNER JOIN wd_areas AS area ON area.hostId = mapping.hostId AND area.id = mapping.areaId
      INNER JOIN wd_beat_plan_schedules AS schedule ON schedule.hostId = mapping.hostId
        AND schedule.beatPlanId = mapping.beatPlanId AND schedule.id = mapping.scheduleId AND schedule.isDeleted = 0
      WHERE mapping.hostId = :hostId AND mapping.beatPlanId IN (:planIds) AND mapping.isDeleted = 0
      ORDER BY mapping.beatPlanId, area.id
    `, { replacements: { hostId, planIds }, type: QueryTypes.SELECT, transaction });
  }

  planCustomers(hostId: number, planIds: number[], transaction?: Transaction) {
    return sequelize.query<{ beatPlanId: number | string; id: number | string; customerName: string | null }>(`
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
    `, { replacements: { hostId, planIds }, type: QueryTypes.SELECT, transaction });
  }

  findSchedule(hostId: number, beatPlanId: number, id: number, transaction?: Transaction) {
    return BeatPlanSchedule.findOne({
      where: { hostId, beatPlanId, id, isDeleted: 0 }, transaction,
      lock: transaction ? transaction.LOCK.UPDATE : undefined,
    });
  }

  listSchedules(hostId: number, beatPlanId: number, transaction?: Transaction) {
    return BeatPlanSchedule.findAll({
      where: { hostId, beatPlanId, isDeleted: 0 },
      include: [{ model: BeatPlanScheduleRevision, as: 'revisions', required: false,
        where: { hostId, beatPlanId, isDeleted: 0 } }],
      order: [['id', 'ASC'], [{ model: BeatPlanScheduleRevision, as: 'revisions' }, 'effectiveDate', 'ASC'],
        [{ model: BeatPlanScheduleRevision, as: 'revisions' }, 'id', 'ASC']], transaction,
    });
  }

  createSchedule(data: Omit<BeatPlanScheduleAttributes, 'id' | 'isEnabled' | 'isDeleted'>, transaction: Transaction) {
    return BeatPlanSchedule.create(data, { transaction });
  }

  revisionAt(hostId: number, beatPlanId: number, scheduleId: number, date: number, transaction: Transaction) {
    return BeatPlanScheduleRevision.findOne({
      where: { hostId, beatPlanId, scheduleId, isDeleted: 0, effectiveDate: { [Op.lte]: date } },
      order: [['effectiveDate', 'DESC'], ['id', 'DESC']], transaction,
    });
  }

  createRevision(data: Omit<BeatPlanScheduleRevisionAttributes, 'id' | 'isDeleted'>, transaction: Transaction) {
    return BeatPlanScheduleRevision.create(data, { transaction });
  }

  activeMemberships(hostId: number, beatPlanId: number, transaction: Transaction) {
    return BeatPlanCustomer.findAll({
      where: { hostId, beatPlanId, isEnabled: 1, isDeleted: 0 },
      transaction, lock: transaction.LOCK.UPDATE,
    });
  }

  memberships(hostId: number, beatPlanId: number, scheduleId: number, transaction: Transaction) {
    return BeatPlanCustomer.findAll({
      where: { hostId, beatPlanId, scheduleId, isEnabled: 1, isDeleted: 0 },
      transaction, lock: transaction.LOCK.UPDATE,
    });
  }

  createMemberships(hostId: number, beatPlanId: number, scheduleId: number, ids: number[], now: number, transaction: Transaction) {
    return BeatPlanCustomer.bulkCreate(
      ids.map((customerId) => ({ hostId, beatPlanId, scheduleId, customerId, createdAt: now, updatedAt: now })),
      { transaction, validate: true }
    );
  }

  listCustomers(hostId: number, beatPlanId: number, scheduleId: number, page: number, limit: number, transaction?: Transaction) {
    return BeatPlanCustomer.findAndCountAll({
      where: { hostId, beatPlanId, scheduleId, isEnabled: 1, isDeleted: 0 },
      include: [{ model: Customer, as: 'customer', required: true,
        where: { hostId, isDeleted: 0 }, attributes: ['id', 'customerName', 'customerCode', 'localId', 'mobile'] }],
      order: [['id', 'ASC']], limit, offset: (page - 1) * limit, transaction,
    });
  }

  scheduleCustomers(hostId: number, beatPlanId: number, transaction: Transaction) {
    return sequelize.query<{ scheduleId: number | string; id: number | string; customerName: string | null }>(`
      SELECT membership.scheduleId, customer.id, customer.customerName
      FROM wd_beat_plan_customers AS membership
      INNER JOIN wd_customers AS customer
        ON customer.id = membership.customerId AND customer.hostId = :hostId AND customer.isDeleted = 0
      WHERE membership.hostId = :hostId AND membership.beatPlanId = :beatPlanId
        AND membership.isEnabled = 1 AND membership.isDeleted = 0
      ORDER BY membership.scheduleId, membership.id
    `, { replacements: { hostId, beatPlanId }, type: QueryTypes.SELECT, transaction });
  }
}

export default new BeatPlanRepository();
