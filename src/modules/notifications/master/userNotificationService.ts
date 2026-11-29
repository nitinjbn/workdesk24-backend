import { DateTimeFormatUtil } from '../../../shared/utils/date-time-format.util';
import { createConfiguredError } from '../../../shared/utils/error.util';
import notificationFacade from '../NotificationFacade';
import { SyncUserSettingsNotificationPayload, PushNotificationDeliveryResult } from './types/user-notification.types';
import { CommonUtil } from '../../../shared/utils/common.util';
import { NotificationType, NotificationAction } from '../channels/push/types/push.types';
import pushNotificationsRepository from '../repositories/push.notifications.repository';
import userDeviceService from '../../auth/services/user-device.service';
import { logger } from '../../../config/database';

class UserNotificationService {
  async syncUserSettingsForUsers(hostId: number, userIds: number[]): Promise<void> {
    if (userIds.length === 0) return;

    let devices: Awaited<ReturnType<typeof userDeviceService.findActiveDevicesByUsers>>;
    try {
      devices = await userDeviceService.findActiveDevicesByUsers(hostId, userIds);
    } catch (error: unknown) {
      logger.error('Failed to find recipients for user settings sync', {
        hostId,
        errorType: error instanceof Error ? error.name : 'UnknownError',
      });
      return;
    }

    const sentTokens = new Set<string>();
    for (const device of devices) {
      const fcmToken = device.fcmToken?.trim();
      const deviceId = device.deviceId?.trim();
      if (!fcmToken || !deviceId) continue;

      const recipientKey = JSON.stringify([device.userId, fcmToken]);
      if (sentTokens.has(recipientKey)) continue;
      sentTokens.add(recipientKey);

      try {
        const result = await this.syncUserSettings({
          hostId,
          userId: device.userId,
          deviceId,
          fcmToken,
        });
        if (result.status === 'FAILED') {
          logger.error('User settings sync notification failed', { hostId, userId: device.userId });
        }
      } catch (error: unknown) {
        logger.error('Failed to send user settings sync notification', {
          hostId,
          userId: device.userId,
          errorType: error instanceof Error ? error.name : 'UnknownError',
        });
      }
    }
  }

  async syncUserSettings(payload: SyncUserSettingsNotificationPayload): Promise<PushNotificationDeliveryResult> {
    const { hostId, userId, deviceId } = payload;
    const fcmToken = `${payload.fcmToken || ''}`.trim();
    
    if (!hostId || !userId || !deviceId || !fcmToken) {
      //throw createConfiguredError('VALIDATION_ERROR', 'hostId, userId, deviceId and FCM token are required');
      console.warn('Missing required parameters for syncUserSettings notification:', { hostId, userId, deviceId });
        return {
            deliveryChannel: 'PUSH',
            notificationId: null,
            notificationLogId: null,
            destination: fcmToken,
            messageId: null,
            provider: null,
            status: 'FAILED',
            failedReason: 'Missing required parameters for syncUserSettings notification',
            sentAt: null,
        }; 
    }

    const notificationPayload = {
      token: fcmToken,
      data: {
        title: 'Settings Updated',
        body: 'Your settings have been updated.',
        notificationId: CommonUtil.generateUUID(),
        notificationType: NotificationType.SETTINGS,
        action: NotificationAction.REFRESH_USER_SETTINGS,
        silent: 'true',
        timestamp: DateTimeFormatUtil.getCurrentUnixTime().toString(),
      },
      android: {
        priority: "high"   // Ensures delivery even in Doze mode
      }
    };
    const sendResult = await notificationFacade.send({
      channel: 'PUSH',
      payload: notificationPayload,
    });

    const notificationLog = await pushNotificationsRepository.savePushNotification({
      hostId,
      userId,
      deviceId,
      fcmToken,
      notificationId: notificationPayload.data.notificationId,
      notificationType: NotificationType.SETTINGS,
      action: NotificationAction.REFRESH_USER_SETTINGS,
      status: sendResult.success ? 'SENT' : 'FAILED',
      providerMessageId: sendResult.messageId || null,
      provider: sendResult.provider || null,
      failureReason: sendResult.error || null,
      sentAt: sendResult.success ? DateTimeFormatUtil.getCurrentUnixTime() : null,
      payload: notificationPayload.data,
      deliveryMode: 'SILENT',
      priority: 'HIGH',
    });
    //console.log("###################### notificationLog:", notificationLog);

    if (!sendResult.success) {
      return {
        deliveryChannel: 'PUSH',
        notificationId: notificationPayload.data.notificationId,
        notificationLogId: notificationLog?.id || null,
        destination: fcmToken,
        messageId: sendResult.messageId || null,
        provider: sendResult.provider || null,
        status: 'FAILED',
        failedReason: sendResult.error || 'Failed to send settings sync notification',
        sentAt: null,
      };
    }

    return {
      deliveryChannel: 'PUSH',
      notificationId: notificationPayload.data.notificationId,
      notificationLogId: notificationLog?.id || null,
      destination: fcmToken,
      messageId: sendResult.messageId || null,
      provider: sendResult.provider || null,
      status: 'SENT',
      failedReason: null,
      sentAt: DateTimeFormatUtil.getCurrentUnixTime(),
    };
  }
}

export default new UserNotificationService();
