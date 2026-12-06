import { DateTimeFormatUtil } from '../../../shared/utils/date-time-format.util';
import { CommonUtil } from '../../../shared/utils/common.util';
import { logger } from '../../../config/database';
import notificationFacade from '../NotificationFacade';
import visitPlanRepository from '../../staff/repositories/visit-plan.repository';
import type { VisitPlanRepository } from '../../staff/repositories/visit-plan.repository';
import userRepository from '../../auth/repositories/user.repository';
import type { UserRepository } from '../../auth/repositories/user.repository';
import pushNotificationsRepository from '../repositories/push.notifications.repository';
import { NotificationAction, NotificationType } from '../channels/push/types/push.types';
import { VisiblePushNotificationService } from '../channels/push/VisiblePushNotificationService';

type VisitNotificationEvent = 'VISIT_SCHEDULED' | 'VISIT_RESCHEDULED';

export interface VisitPlanNotificationDetails {
  id: number;
  hostId: number;
  assignedUserId: number;
  customerId: number;
  customerName: string;
  scheduledDate: number;
  scheduledDateFormatted: string;
  scheduledTime?: string | null;
}

export class VisitNotificationService {
  private readonly delivery: VisiblePushNotificationService;

  constructor(
    private readonly visits: Pick<VisitPlanRepository, 'findUser'> = visitPlanRepository,
    users: Pick<UserRepository, 'findActiveDevicesByUser'> = userRepository,
    notifications: typeof notificationFacade = notificationFacade,
    pushLogs: typeof pushNotificationsRepository = pushNotificationsRepository
  ) {
    this.delivery = new VisiblePushNotificationService(users, notifications, pushLogs);
  }

  async notifyVisitScheduled(
    visit: VisitPlanNotificationDetails,
    actorUserId: number | null
  ): Promise<void> {
    if (visit.assignedUserId === actorUserId) return;
    await this.notifyAssignee(visit, actorUserId, 'VISIT_SCHEDULED');
  }

  async notifyVisitRescheduled(
    visit: VisitPlanNotificationDetails,
    actorUserId: number | null
  ): Promise<void> {
    if (visit.assignedUserId === actorUserId) return;
    await this.notifyAssignee(visit, actorUserId, 'VISIT_RESCHEDULED');
  }

  private async notifyAssignee(
    visit: VisitPlanNotificationDetails,
    actorUserId: number | null,
    event: VisitNotificationEvent
  ): Promise<void> {
    const context = {
      hostId: visit.hostId,
      visitId: visit.id,
      recipientUserId: visit.assignedUserId,
      actorUserId,
      event,
    };

    try {
      const eligibleUser = await this.visits.findUser(visit.hostId, visit.assignedUserId);
      if (!eligibleUser) {
        logger.warn('Skipping visit push notification for an ineligible recipient', context);
        return;
      }

      let assignedByName: string | null = null;
      if (actorUserId !== null) {
        try {
          const actor = await this.visits.findUser(visit.hostId, actorUserId, undefined, false);
          const name = typeof actor?.name === 'string' ? actor.name.trim() : '';
          assignedByName = name || null;
        } catch (error) {
          logger.warn('Unable to load visit assigner name for push notification', {
            ...context,
            errorType: error instanceof Error ? error.name : 'UnknownError',
          });
        }
      }

      const notificationId = CommonUtil.generateUUID();
      const title = event === 'VISIT_SCHEDULED' ? 'New Visit Scheduled' : 'Visit Rescheduled';
      const customerName = visit.customerName.trim() || `Customer #${visit.customerId}`;
      const scheduledFor = visit.scheduledTime
        ? `${visit.scheduledDateFormatted} at ${visit.scheduledTime}`
        : visit.scheduledDateFormatted;
      const byAssigner = assignedByName ? ` by ${assignedByName}` : '';
      const body =
        event === 'VISIT_SCHEDULED'
          ? `A visit to ${customerName} is scheduled for ${scheduledFor}${byAssigner}.`
          : `A visit to ${customerName} has been rescheduled to ${scheduledFor}${byAssigner}.`;
      const data: Record<string, string> = {
        notificationId,
        notificationType: NotificationType.VISIT,
        action: NotificationAction.OPEN_VISIT,
        event,
        visitId: String(visit.id),
        customerId: String(visit.customerId),
        customerName,
        scheduledDate: String(visit.scheduledDate),
        scheduledDateFormatted: visit.scheduledDateFormatted,
        scheduledTime: visit.scheduledTime ?? '',
        title,
        body,
        timestamp: DateTimeFormatUtil.getCurrentUnixTime().toString(),
      };
      if (assignedByName) data.assignedByName = assignedByName;

      await this.delivery.send({
        hostId: visit.hostId,
        userId: visit.assignedUserId,
        notificationId,
        notificationType: NotificationType.VISIT,
        action: NotificationAction.OPEN_VISIT,
        event,
        data,
        context: { visitId: visit.id },
      });
    } catch (error) {
      logger.error('Failed to prepare visit push notification', {
        ...context,
        errorType: error instanceof Error ? error.name : 'UnknownError',
      });
    }
  }
}

export default new VisitNotificationService();
