import type { Transaction } from 'sequelize';
import type BeatPlan from '../../../models/schemas/BeatPlan';
import type BeatPlanSchedule from '../../../models/schemas/BeatPlanSchedule';
import type BeatPlanOccurrence from '../../../models/schemas/BeatPlanOccurrence';
import type VisitPlan from '../../../models/schemas/VisitPlan';
import customerService from '../../master/services/customer.service';
import visitPlanRepository from '../repositories/visit-plan.repository';
import generationRepository from '../repositories/beat-plan-generation.repository';
import reconciliationRepository from '../repositories/beat-plan-reconciliation.repository';
import visitPlanService from './visit-plan.service';
import { beatRevisionForDay, beatVisitIsEligible, isBeatCycle } from './beat-plan-recurrence';
import type { CreatedVisit } from './beat-plan-generation.service';

export class BeatPlanReconciliationService {
  lockVisits(plan: BeatPlan, transaction: Transaction, scheduleId?: number, customerIds?: number[]) {
    return reconciliationRepository.visits(Number(plan.hostId), Number(plan.id), transaction, scheduleId, customerIds);
  }

  private eligible(plan: BeatPlan, visit: VisitPlan, now: number): boolean {
    return beatVisitIsEligible(Number(visit.scheduledDate), visit.scheduledTime, plan.timeZone, now);
  }

  async cancel(
    plan: BeatPlan, visits: VisitPlan[], now: number, transaction: Transaction, remarks: string,
    protectRescheduled: boolean
  ): Promise<number> {
    const protectedIds = protectRescheduled
      ? await reconciliationRepository.individuallyRescheduled(
        Number(plan.hostId), visits.map((visit) => Number(visit.id)), transaction
      ) : new Set<number>();
    let count = 0;
    for (const visit of visits) {
      if (protectedIds.has(Number(visit.id)) || !this.eligible(plan, visit, now)) continue;
      await visitPlanService.cancelLockedVisit(visit, remarks, now, transaction, { type: 'SYSTEM' });
      count += 1;
    }
    return count;
  }

  async schedule(
    plan: BeatPlan, schedule: BeatPlanSchedule, visits: VisitPlan[], effectiveDate: number,
    now: number, transaction: Transaction
  ): Promise<{ count: number; notifications: CreatedVisit[] }> {
    const revisions = await generationRepository.revisions(
      Number(plan.hostId), Number(plan.id), Number(schedule.id), transaction
    );
    const protectedIds = await reconciliationRepository.individuallyRescheduled(
      Number(plan.hostId), visits.map((visit) => Number(visit.id)), transaction
    );
    let count = 0;
    const notifications: CreatedVisit[] = [];
    for (const visit of visits) {
      const occurrence = visit.get('beatPlanOccurrence') as BeatPlanOccurrence | undefined;
      if (!occurrence) throw new Error('Generated Visit Plan occurrence is missing');
      const day = Number(occurrence.occurrenceDate);
      if (day < effectiveDate || protectedIds.has(Number(visit.id)) || !this.eligible(plan, visit, now)) continue;
      const revision = beatRevisionForDay(revisions, day);
      if (!revision) throw new Error(`Missing revision for Beat Plan schedule ${schedule.id}`);
      if (!isBeatCycle(day, Number(schedule.startDate), plan.timeZone, revision) ||
          !beatVisitIsEligible(day, revision.scheduledTime, plan.timeZone, now)) {
        await visitPlanService.cancelLockedVisit(visit, 'Beat Plan schedule changed', now, transaction, { type: 'SYSTEM' });
        count += 1;
      } else if ((visit.scheduledTime ?? null) !== (revision.scheduledTime ?? null)) {
        const oldScheduledTime = visit.scheduledTime ?? null;
        await visitPlanRepository.updateVisit(visit, {
          scheduledTime: revision.scheduledTime ?? null,
          rescheduleRevision: Number(visit.rescheduleRevision) + 1,
          updatedAt: now,
        }, transaction);
        await visitPlanRepository.historyCreate({
          hostId: Number(plan.hostId), visitId: visit.id, customerId: visit.customerId,
          eventType: 'VISIT_BEAT_RECONCILED', actorType: 'SYSTEM', performedBy: null,
          oldScheduledDate: visit.scheduledDate, newScheduledDate: visit.scheduledDate,
          oldScheduledTime, newScheduledTime: revision.scheduledTime ?? null,
          remarks: 'Beat Plan schedule changed', eventAt: now, createdAt: now, updatedAt: now,
        }, transaction);
        const customer = await generationRepository.customer(Number(plan.hostId), Number(visit.customerId), transaction);
        if (!customer) throw new Error(`Beat Plan customer ${visit.customerId} is unavailable`);
        notifications.push({
          id: Number(visit.id), hostId: Number(plan.hostId), customerId: Number(visit.customerId),
          assignedUserId: Number(visit.assignedUserId), customerName: customer.customerName ?? '',
          scheduledDate: Number(visit.scheduledDate), scheduledTime: revision.scheduledTime ?? null,
          timeZone: plan.timeZone,
        });
        count += 1;
      }
    }
    return { count, notifications };
  }

  async reassign(
    plan: BeatPlan, visits: VisitPlan[], assignedUserId: number, now: number, transaction: Transaction
  ): Promise<{ count: number; notifications: CreatedVisit[] }> {
    const notifications: CreatedVisit[] = [];
    for (const visit of visits) {
      if (Number(visit.assignedUserId) === assignedUserId || !this.eligible(plan, visit, now)) continue;
      const customer = await generationRepository.customer(Number(plan.hostId), Number(visit.customerId), transaction);
      if (!customer) throw new Error(`Beat Plan customer ${visit.customerId} is unavailable`);
      await customerService.assignUserIfCustomerRestricted(
        Number(plan.hostId), Number(visit.customerId), assignedUserId, transaction
      );
      await visitPlanRepository.updateVisit(visit, {
        assignedUserId, rescheduleRevision: Number(visit.rescheduleRevision) + 1, updatedAt: now,
      }, transaction);
      await visitPlanRepository.historyCreate({
        hostId: Number(plan.hostId), visitId: visit.id, customerId: visit.customerId,
        eventType: 'VISIT_BEAT_RECONCILED', actorType: 'SYSTEM', performedBy: null,
        oldScheduledDate: visit.scheduledDate, newScheduledDate: visit.scheduledDate,
        oldScheduledTime: visit.scheduledTime ?? null, newScheduledTime: visit.scheduledTime ?? null,
        remarks: 'Beat Plan employee reassigned', eventAt: now, createdAt: now, updatedAt: now,
      }, transaction);
      notifications.push({
        id: Number(visit.id), hostId: Number(plan.hostId), customerId: Number(visit.customerId),
        assignedUserId, customerName: customer.customerName ?? '',
        scheduledDate: Number(visit.scheduledDate), scheduledTime: visit.scheduledTime ?? null,
        timeZone: plan.timeZone,
      });
    }
    return { count: notifications.length, notifications };
  }
}

export default new BeatPlanReconciliationService();
