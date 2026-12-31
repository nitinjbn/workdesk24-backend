import { Op, Transaction } from 'sequelize';
import {
  BeatPlan, BeatPlanCustomer, BeatPlanOccurrence, BeatPlanSchedule,
  BeatPlanScheduleRevision, Customer, User, VisitPlan, VisitPlanHistory, sequelize,
} from '../../../models';

export class BeatPlanGenerationRepository {
  transaction<T>(work: (transaction: Transaction) => Promise<T>): Promise<T> {
    return sequelize.transaction(work);
  }

  activePlans(afterId: number, limit: number) {
    return BeatPlan.findAll({
      attributes: ['id', 'hostId', 'selectionType'],
      where: { id: { [Op.gt]: afterId }, status: 'ACTIVE', isEnabled: 1, isDeleted: 0 },
      order: [['id', 'ASC']], limit,
    });
  }

  lockPlan(hostId: number, id: number, transaction: Transaction) {
    return BeatPlan.findOne({
      where: { id, hostId, selectionType: 'CUSTOMER', status: 'ACTIVE', isEnabled: 1, isDeleted: 0 },
      transaction, lock: transaction.LOCK.UPDATE,
    });
  }

  schedules(hostId: number, beatPlanId: number) {
    return BeatPlanSchedule.findAll({
      attributes: ['id'], where: { hostId, beatPlanId, isEnabled: 1, isDeleted: 0 },
      order: [['id', 'ASC']],
    });
  }

  lockSchedule(hostId: number, beatPlanId: number, id: number, transaction: Transaction) {
    return BeatPlanSchedule.findOne({
      where: { hostId, beatPlanId, id, isEnabled: 1, isDeleted: 0 },
      transaction, lock: transaction.LOCK.UPDATE,
    });
  }

  revisions(hostId: number, beatPlanId: number, scheduleId: number, transaction: Transaction) {
    return BeatPlanScheduleRevision.findAll({
      where: { hostId, beatPlanId, scheduleId, isDeleted: 0 },
      order: [['effectiveDate', 'ASC'], ['id', 'ASC']], transaction,
    });
  }

  customers(hostId: number, beatPlanId: number, scheduleId: number, transaction: Transaction) {
    return BeatPlanCustomer.findAll({
      where: { hostId, beatPlanId, scheduleId, isEnabled: 1, isDeleted: 0 },
      order: [['customerId', 'ASC']], transaction, lock: transaction.LOCK.UPDATE,
    });
  }

  customer(hostId: number, id: number, transaction: Transaction) {
    return Customer.findOne({
      where: { hostId, id, isDeleted: 0 },
      attributes: ['id', 'localId', 'customerName'], transaction,
    });
  }

  user(hostId: number, id: number, transaction: Transaction) {
    return User.findOne({ where: { hostId, id, isDeleted: 0 }, attributes: ['id'], transaction });
  }

  occurrence(hostId: number, beatPlanId: number, scheduleId: number, occurrenceDate: number, transaction: Transaction) {
    return BeatPlanOccurrence.findOne({
      where: { hostId, beatPlanId, scheduleId, occurrenceDate },
      transaction, lock: transaction.LOCK.UPDATE,
    });
  }

  futureOccurrences(hostId: number, beatPlanId: number, scheduleId: number, today: number, transaction: Transaction) {
    return BeatPlanOccurrence.findAll({
      attributes: ['occurrenceDate'],
      where: { hostId, beatPlanId, scheduleId, occurrenceDate: { [Op.gte]: today }, isDeleted: 0 },
      order: [['occurrenceDate', 'ASC']],
      transaction,
    });
  }

  createOccurrence(hostId: number, beatPlanId: number, scheduleId: number, occurrenceDate: number, now: number, transaction: Transaction) {
    return BeatPlanOccurrence.create({
      hostId, beatPlanId, scheduleId, occurrenceDate, generationOutcome: 'GENERATED', createdAt: now, updatedAt: now,
    }, { transaction });
  }

  visits(hostId: number, occurrenceId: number, transaction: Transaction) {
    return VisitPlan.findAll({
      where: { hostId, beatPlanOccurrenceId: occurrenceId },
      attributes: ['id', 'customerId', 'status', 'isDeleted'],
      transaction, lock: transaction.LOCK.UPDATE,
    });
  }

  createVisit(data: {
    hostId: number; customerId: number; customerLocalId: string | null; assignedUserId: number;
    scheduledDate: number; scheduledTime: string | null; remarks: string | null; beatPlanId: number; beatPlanOccurrenceId: number;
    createdByUserId: null; createdAt: number; updatedAt: number; status: 'SCHEDULED';
  }, transaction: Transaction) {
    return VisitPlan.create(data, { transaction });
  }

  createHistory(hostId: number, visitId: number, customerId: number, scheduledDate: number, scheduledTime: string | null, now: number, transaction: Transaction) {
    return VisitPlanHistory.create({
      hostId, visitId, customerId, eventType: 'VISIT_SCHEDULED', actorType: 'SYSTEM', performedBy: null,
      newScheduledDate: scheduledDate, newScheduledTime: scheduledTime, eventAt: now, createdAt: now, updatedAt: now,
    }, { transaction });
  }
}

export default new BeatPlanGenerationRepository();
