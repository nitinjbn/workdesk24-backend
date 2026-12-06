import { Op, QueryTypes, Transaction, WhereOptions } from 'sequelize';
import {
  BeatPlan, BeatPlanCustomer, BeatPlanSchedule,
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

  creatorNames(hostId: number, ids: number[], transaction?: Transaction) {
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

  async conflictingMemberships(hostId: number, beatPlanId: number, customerIds: number[], transaction: Transaction, excludeScheduleId?: number) {
    return BeatPlanCustomer.findAll({
      where: { hostId, beatPlanId, customerId: { [Op.in]: customerIds }, isEnabled: 1, isDeleted: 0,
        ...(excludeScheduleId === undefined ? {} : { scheduleId: { [Op.ne]: excludeScheduleId } }) },
      include: [{ model: BeatPlanSchedule, as: 'schedule', required: true,
        where: { hostId, beatPlanId, isEnabled: 1, isDeleted: 0 }, attributes: [] }],
      transaction, lock: transaction.LOCK.UPDATE,
    });
  }

  async hasDuplicateActiveMemberships(hostId: number, beatPlanId: number, transaction: Transaction) {
    const rows = await sequelize.query<{ customerId: number }>(`
      SELECT m.customerId FROM wd_beat_plan_customers m
      INNER JOIN wd_beat_plan_schedules s
        ON s.id = m.scheduleId AND s.hostId = m.hostId AND s.beatPlanId = m.beatPlanId
      WHERE m.hostId = :hostId AND m.beatPlanId = :beatPlanId AND m.isEnabled = 1 AND m.isDeleted = 0
        AND s.isEnabled = 1 AND s.isDeleted = 0
      GROUP BY m.customerId HAVING COUNT(DISTINCT m.scheduleId) > 1 LIMIT 1
    `, { replacements: { hostId, beatPlanId }, type: QueryTypes.SELECT, transaction });
    return rows.length > 0;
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
}

export default new BeatPlanRepository();
