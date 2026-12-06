import { Op, Transaction } from 'sequelize';
import { BeatPlanOccurrence, VisitPlan, VisitPlanHistory } from '../../../models';

export class BeatPlanReconciliationRepository {
  visits(
    hostId: number,
    beatPlanId: number,
    transaction: Transaction,
    scheduleId?: number,
    customerIds?: number[]
  ) {
    return VisitPlan.findAll({
      where: {
        hostId, beatPlanId, isDeleted: 0, status: 'SCHEDULED',
        ...(customerIds ? { customerId: { [Op.in]: customerIds } } : {}),
      },
      include: [{
        model: BeatPlanOccurrence, as: 'beatPlanOccurrence', required: true,
        attributes: ['id', 'scheduleId', 'occurrenceDate'],
        where: { hostId, beatPlanId, ...(scheduleId === undefined ? {} : { scheduleId }) },
      }],
      order: [['id', 'ASC']],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
  }

  async individuallyRescheduled(hostId: number, visitIds: number[], transaction: Transaction): Promise<Set<number>> {
    if (!visitIds.length) return new Set();
    const rows = await VisitPlanHistory.findAll({
      attributes: ['visitId'],
      where: { hostId, visitId: { [Op.in]: visitIds }, actorType: 'USER', eventType: 'VISIT_RESCHEDULED' },
      transaction,
      lock: transaction.LOCK.UPDATE,
      raw: true,
    });
    return new Set(rows.map((row) => Number(row.visitId)));
  }
}

export default new BeatPlanReconciliationRepository();
