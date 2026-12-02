import { DateTimeFormatUtil } from '../../../shared/utils/date-time-format.util';
import { CommonUtil } from '../../../shared/utils/common.util';
import { logger } from '../../../config/database';
import notificationFacade from '../NotificationFacade';
import taskRepository, { TaskRepository } from '../../task/repositories/task.repository';
import userRepository, { UserRepository } from '../../auth/repositories/user.repository';
import pushNotificationsRepository from '../repositories/push.notifications.repository';
import { NotificationAction, NotificationType } from '../channels/push/types/push.types';
import { VisiblePushNotificationService } from '../channels/push/VisiblePushNotificationService';

type TaskNotificationEvent = 'TASK_CREATED' | 'TASK_REASSIGNED';

interface TaskNotificationDetails {
  id: number;
  hostId: number;
  title?: string | null;
  taskNumber?: string | number | null;
  assignedToUserId?: number | null;
}

export class TaskNotificationService {
  private readonly delivery: VisiblePushNotificationService;

  constructor(
    private readonly tasks: Pick<TaskRepository, 'findAssignee'> = taskRepository,
    users: Pick<UserRepository, 'findActiveDevicesByUser'> = userRepository,
    notifications: typeof notificationFacade = notificationFacade,
    pushLogs: typeof pushNotificationsRepository = pushNotificationsRepository
  ) {
    this.delivery = new VisiblePushNotificationService(users, notifications, pushLogs);
  }

  async notifyTaskCreated(task: TaskNotificationDetails, actorUserId: number): Promise<void> {
    if (!task.assignedToUserId || Number(task.assignedToUserId) === actorUserId) return;

    const title = 'New Task Assigned';
    const taskTitle = this.taskTitle(task);
    const taskNumber = this.taskNumber(task);
    const body = taskNumber
      ? `You have been assigned Task #${taskNumber}: ${taskTitle}.`
      : `You have been assigned a task: ${taskTitle}.`;

    await this.notifyUser(task, Number(task.assignedToUserId), 'TASK_CREATED', title, body);
  }

  async notifyTaskReassigned(
    task: TaskNotificationDetails,
    previousAssigneeId: number | null,
    newAssigneeId: number | null,
    actorUserId: number
  ): Promise<void> {
    if (!newAssigneeId || previousAssigneeId === newAssigneeId) return;

    const taskTitle = this.taskTitle(task);
    const taskNumber = this.taskNumber(task);
    const reference = taskNumber ? `Task #${taskNumber}: ${taskTitle}` : `Task ${taskTitle}`;
    const deliveries: Promise<void>[] = [];

    if (previousAssigneeId && previousAssigneeId !== actorUserId) {
      deliveries.push(
        this.notifyUser(
          task,
          previousAssigneeId,
          'TASK_REASSIGNED',
          'Task Reassigned',
          `${reference} has been reassigned to another team member.`
        )
      );
    }

    if (newAssigneeId !== actorUserId) {
      deliveries.push(
        this.notifyUser(
          task,
          newAssigneeId,
          'TASK_REASSIGNED',
          'Task Assigned to You',
          taskNumber
            ? `You have been assigned Task #${taskNumber}: ${taskTitle}.`
            : `You have been assigned a task: ${taskTitle}.`
        )
      );
    }

    await Promise.all(deliveries);
  }

  private async notifyUser(
    task: TaskNotificationDetails,
    userId: number,
    event: TaskNotificationEvent,
    title: string,
    body: string
  ): Promise<void> {
    const context = { hostId: task.hostId, taskId: task.id, recipientUserId: userId, event };

    try {
      const eligibleUser = await this.tasks.findAssignee(task.hostId, userId);
      if (!eligibleUser) {
        logger.warn('Skipping task push notification for an ineligible recipient', context);
        return;
      }

      const notificationId = CommonUtil.generateUUID();
      const data: Record<string, string> = {
        notificationId,
        notificationType: NotificationType.TASK,
        action: NotificationAction.OPEN_TASK_DETAILS,
        event,
        taskId: String(task.id),
        title,
        body,
        timestamp: DateTimeFormatUtil.getCurrentUnixTime().toString(),
      };
      const taskNumber = this.taskNumber(task);
      if (taskNumber) data.taskNumber = taskNumber;

      await this.delivery.send({
        hostId: task.hostId,
        userId,
        notificationId,
        notificationType: NotificationType.TASK,
        action: NotificationAction.OPEN_TASK_DETAILS,
        event,
        data,
        context: { taskId: task.id },
      });
    } catch (_error) {
      logger.error('Failed to prepare task push notification', context);
    }
  }

  private taskTitle(task: TaskNotificationDetails): string {
    return typeof task.title === 'string' && task.title.trim() ? task.title.trim() : 'Untitled task';
  }

  private taskNumber(task: TaskNotificationDetails): string | null {
    if (typeof task.taskNumber === 'number' && Number.isFinite(task.taskNumber)) {
      return String(task.taskNumber);
    }
    if (typeof task.taskNumber === 'string' && task.taskNumber.trim()) {
      return task.taskNumber.trim();
    }
    return null;
  }
}

export default new TaskNotificationService();
