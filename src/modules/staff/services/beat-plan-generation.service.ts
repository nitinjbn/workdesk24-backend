import moment from 'moment-timezone';
import type { Transaction } from 'sequelize';
import type BeatPlan from '../../../models/schemas/BeatPlan';
import type BeatPlanSchedule from '../../../models/schemas/BeatPlanSchedule';
import { logger } from '../../../config/database';
import customerService from '../../master/services/customer.service';
import visitNotificationService, { type VisitPlanNotificationDetails } from '../../notifications/visit/visitNotificationService';
import { getHostDateTimeSettings } from '../../../shared/utils/host-settings.util';
import generationRepository, { BeatPlanGenerationRepository } from '../repositories/beat-plan-generation.repository';
import { beatRevisionForDay, beatVisitIsEligible, isBeatCycle, rollingBeatDays } from './beat-plan-recurrence';

export type CreatedVisit = Omit<VisitPlanNotificationDetails, 'scheduledDateFormatted'> & { timeZone: string };

export class BeatPlanGenerationService {
  constructor(
    private readonly repo: BeatPlanGenerationRepository = generationRepository,
    private readonly assignments: Pick<typeof customerService, 'assignUserIfCustomerRestricted'> = customerService,
    private readonly notifications: Pick<typeof visitNotificationService, 'notifyVisitScheduled' | 'notifyVisitRescheduled'> = visitNotificationService,
    private readonly settings = getHostDateTimeSettings
  ) {}

  async generateAll(): Promise<void> {
    let afterId = 0;
    const failures: Error[] = [];
    for (;;) {
      const plans = await this.repo.activePlans(afterId, 100);
      if (!plans.length) break;
      for (const plan of plans) {
        afterId = Number(plan.id);
        if (plan.selectionType === 'AREA') continue;
        try {
          await this.generatePlan(Number(plan.hostId), Number(plan.id));
        } catch (error) {
          logger.error('Beat Plan generation failed', {
            hostId: Number(plan.hostId), beatPlanId: Number(plan.id),
            error: error instanceof Error ? error.message : String(error),
          });
          failures.push(error instanceof Error ? error : new Error(String(error)));
        }
      }
    }
    if (failures.length) throw new Error(`${failures.length} Beat Plans failed generation; see per-plan errors`);
  }

  async generatePlan(hostId: number, beatPlanId: number): Promise<void> {
    const schedules = await this.repo.schedules(hostId, beatPlanId);
    for (const schedule of schedules) {
      for (let offset = 0; offset < 30; offset += 1) {
        const created = await this.generateOffset(hostId, beatPlanId, Number(schedule.id), offset);
        await this.notify(created);
      }
    }
  }

  private async generateOffset(hostId: number, beatPlanId: number, scheduleId: number, offset: number): Promise<CreatedVisit[]> {
    return this.repo.transaction(async (transaction) => {
      const plan = await this.repo.lockPlan(hostId, beatPlanId, transaction);
      if (!plan || plan.selectionType !== 'CUSTOMER') return [];
      const schedule = await this.repo.lockSchedule(hostId, beatPlanId, scheduleId, transaction);
      if (!schedule) return [];
      const now = Math.floor(Date.now() / 1000);
      const days = rollingBeatDays(now, plan.timeZone);
      const day = days[offset];
      return this.generateCycle(plan, schedule, day, now, transaction);
    });
  }

  async generateSchedule(
    plan: BeatPlan, schedule: BeatPlanSchedule, now: number, transaction: Transaction
  ): Promise<CreatedVisit[]> {
    if (plan.selectionType !== 'CUSTOMER' || plan.status !== 'ACTIVE' || Number(plan.isEnabled) !== 1 ||
        Number(schedule.isEnabled) !== 1 || Number(schedule.isDeleted) !== 0) return [];
    const created: CreatedVisit[] = [];
    const window = rollingBeatDays(now, plan.timeZone);
    const occurrences = await this.repo.futureOccurrences(
      Number(plan.hostId), Number(plan.id), Number(schedule.id), window[0], transaction
    );
    const days = [...new Set([...window, ...occurrences.map((item) => Number(item.occurrenceDate))])]
      .sort((a, b) => a - b);
    for (const day of days) {
      created.push(...await this.generateCycle(plan, schedule, day, now, transaction));
    }
    return created;
  }

  private async generateCycle(
    plan: BeatPlan, schedule: BeatPlanSchedule, day: number, now: number, transaction: Transaction
  ): Promise<CreatedVisit[]> {
      const hostId = Number(plan.hostId);
      const beatPlanId = Number(plan.id);
      const scheduleId = Number(schedule.id);
      if (plan.generationNotBefore != null && day < Number(plan.generationNotBefore)) return [];
      if (day < Number(schedule.startDate)) return [];
      const revisions = await this.repo.revisions(hostId, beatPlanId, scheduleId, transaction);
      const revision = beatRevisionForDay(revisions, day);
      if (!revision) throw new Error(`Missing revision for Beat Plan schedule ${scheduleId}`);
      if (!isBeatCycle(day, Number(schedule.startDate), plan.timeZone, revision)) return [];
      if (!beatVisitIsEligible(day, revision.scheduledTime, plan.timeZone, now)) return [];
      if (!await this.repo.user(hostId, Number(plan.assignedUserId), transaction)) {
        throw new Error(`Beat Plan ${beatPlanId} assigned user is unavailable`);
      }
      let occurrence = await this.repo.occurrence(hostId, beatPlanId, scheduleId, day, transaction);
      if (occurrence && (Number(occurrence.isDeleted) !== 0 || occurrence.generationOutcome !== 'GENERATED')) return [];
      if (!occurrence) {
        occurrence = await this.repo.createOccurrence(hostId, beatPlanId, scheduleId, day, now, transaction);
      }
      const existing = await this.repo.visits(hostId, Number(occurrence.id), transaction);
      const existingCustomers = new Set(existing.map((visit) => Number(visit.customerId)));
      const memberships = await this.repo.customers(hostId, beatPlanId, scheduleId, transaction);
      const created: CreatedVisit[] = [];
      for (const membership of memberships) {
        const customerId = Number(membership.customerId);
        if (existingCustomers.has(customerId)) continue;
        const customer = await this.repo.customer(hostId, customerId, transaction);
        if (!customer) throw new Error(`Beat Plan customer ${customerId} is unavailable`);
        await this.assignments.assignUserIfCustomerRestricted(hostId, customerId, Number(plan.assignedUserId), transaction);
        const visit = await this.repo.createVisit({
          hostId, customerId, customerLocalId: customer.localId ? String(customer.localId) : null,
          assignedUserId: Number(plan.assignedUserId), scheduledDate: day, scheduledTime: revision.scheduledTime ?? null,
          remarks: schedule.remarks ?? null,
          beatPlanId, beatPlanOccurrenceId: Number(occurrence.id), createdByUserId: null,
          createdAt: now, updatedAt: now, status: 'SCHEDULED',
        }, transaction);
        await this.repo.createHistory(hostId, Number(visit.id), customerId, day, revision.scheduledTime ?? null, now, transaction);
        created.push({
          id: Number(visit.id), hostId, customerId, assignedUserId: Number(plan.assignedUserId),
          customerName: customer.customerName ?? '', scheduledDate: day,
          scheduledTime: revision.scheduledTime ?? null, timeZone: plan.timeZone,
        });
        existingCustomers.add(customerId);
      }
      return created;
  }

  async notify(visits: CreatedVisit[], event: 'VISIT_SCHEDULED' | 'VISIT_RESCHEDULED' = 'VISIT_SCHEDULED'): Promise<void> {
    for (const visit of visits) {
      try {
        const settings = await this.settings(visit.hostId);
        const details = {
          ...visit, scheduledDateFormatted: moment.tz(visit.scheduledDate * 1000, visit.timeZone).format(settings.dateFormat),
        };
        if (event === 'VISIT_SCHEDULED') await this.notifications.notifyVisitScheduled(details, null);
        else await this.notifications.notifyVisitRescheduled(details, null);
      } catch (error) {
        logger.error('Failed to notify generated Visit Plan', {
          hostId: visit.hostId, visitId: visit.id, errorType: error instanceof Error ? error.name : 'UnknownError',
        });
      }
    }
  }
}

export default new BeatPlanGenerationService();
