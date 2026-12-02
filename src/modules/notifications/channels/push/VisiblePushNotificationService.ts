import { DateTimeFormatUtil } from '../../../../shared/utils/date-time-format.util';
import { logger } from '../../../../config/database';
import notificationFacade from '../../NotificationFacade';
import userRepository, { type UserRepository } from '../../../auth/repositories/user.repository';
import pushNotificationsRepository from '../../repositories/push.notifications.repository';
import { NotificationAction, NotificationType, PushMessage } from './types/push.types';

interface PushRecipient {
  deviceId: string;
  fcmToken: string;
}

interface VisiblePushPayload {
  hostId: number;
  userId: number;
  notificationId: string;
  notificationType: NotificationType;
  action: NotificationAction;
  event: string;
  data: Record<string, string>;
  context: Record<string, number | string>;
}

export class VisiblePushNotificationService {
  constructor(
    private readonly users: Pick<UserRepository, 'findActiveDevicesByUser'> = userRepository,
    private readonly notifications: typeof notificationFacade = notificationFacade,
    private readonly pushLogs: typeof pushNotificationsRepository = pushNotificationsRepository
  ) {}

  async send(payload: VisiblePushPayload): Promise<void> {
    const context = {
      ...payload.context,
      hostId: payload.hostId,
      recipientUserId: payload.userId,
      event: payload.event,
    };

    try {
      const deviceRows = await this.users.findActiveDevicesByUser(payload.hostId, payload.userId);
      const uniqueDevices = new Map<string, PushRecipient>();
      for (const device of deviceRows) {
        const token = device.fcmToken?.trim();
        if (token && !uniqueDevices.has(token)) {
          uniqueDevices.set(token, {
            deviceId: device.deviceId,
            fcmToken: token,
          });
        }
      }

      if (uniqueDevices.size === 0) {
        logger.warn('Skipping visible push notification because no active device token exists', context);
        return;
      }

      await Promise.all(
        Array.from(uniqueDevices.values(), (device) => this.sendToDevice(payload, device))
      );
    } catch (error) {
      logger.error('Failed to prepare visible push notification', {
        ...context,
        errorType: error instanceof Error ? error.name : 'UnknownError',
      });
    }
  }

  private async sendToDevice(payload: VisiblePushPayload, device: PushRecipient): Promise<void> {
    let success = false;
    let messageId: string | undefined;
    let provider: string | undefined;

    try {
      const message: PushMessage = { token: device.fcmToken, data: payload.data };
      const result = await this.notifications.send({ channel: 'PUSH', payload: message });
      success = result.success;
      messageId = result.messageId;
      provider = result.provider;
    } catch {
      success = false;
    }

    const context = {
      ...payload.context,
      hostId: payload.hostId,
      recipientUserId: payload.userId,
      deviceId: device.deviceId,
      event: payload.event,
    };
    if (!success) logger.error('Visible push delivery failed', context);

    try {
      await this.pushLogs.savePushNotification({
        hostId: payload.hostId,
        userId: payload.userId,
        deviceId: device.deviceId,
        fcmToken: device.fcmToken,
        notificationId: payload.notificationId,
        notificationType: payload.notificationType,
        action: payload.action,
        status: success ? 'SENT' : 'FAILED',
        providerMessageId: messageId || null,
        provider: provider || null,
        failureReason: success ? null : 'Push delivery failed',
        sentAt: success ? DateTimeFormatUtil.getCurrentUnixTime() : null,
        payload: payload.data,
        deliveryMode: 'VISIBLE',
        priority: 'HIGH',
      });
    } catch (error) {
      logger.error('Failed to save visible push delivery log', {
        ...context,
        errorType: error instanceof Error ? error.name : 'UnknownError',
      });
    }
  }
}

export default new VisiblePushNotificationService();
