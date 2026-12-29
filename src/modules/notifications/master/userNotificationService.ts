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
  async sendForceLogout(hostId: number, userId: number): Promise<{
    status: 'SENT' | 'PARTIAL' | 'FAILED' | 'NO_DEVICE';
    sent: number;
    failed: number;
  }> {
    let devices: Awaited<ReturnType<typeof userDeviceService.findActiveDevicesByUsers>>;
    try {
      devices = await userDeviceService.findActiveDevicesByUsers(hostId, [userId]);
    } catch (error: unknown) {
      logger.error('Failed to find force logout push recipients', {
        hostId, userId, errorType: error instanceof Error ? error.name : 'UnknownError',
      });
      return { status: 'FAILED', sent: 0, failed: 0 };
    }

    const tokens = new Set<string>();
    let sent = 0;
    let failed = 0;
    for (const device of devices) {
      const token = device.fcmToken?.trim();
      if (!token || tokens.has(token)) continue;
      tokens.add(token);
      const data = {
        notificationId: CommonUtil.generateUUID(),
        type: NotificationType.SYSTEM,
        action: NotificationAction.FORCE_LOGOUT,
        silent: 'true',
        timestamp: String(Date.now()),
      };
      let success = false;
      let messageId: string | undefined;
      let provider: string | undefined;
      try {
        const result = await notificationFacade.send({ channel: 'PUSH', payload: { token, data } });
        success = result.success;
        messageId = result.messageId;
        provider = result.provider;
      } catch (error: unknown) {
        logger.error('Force logout push send failed', {
          hostId, userId, deviceId: device.deviceId,
          errorType: error instanceof Error ? error.name : 'UnknownError',
        });
      }
      if (success) sent++;
      else {
        failed++;
        logger.error('Force logout push delivery failed', { hostId, userId, deviceId: device.deviceId });
      }

      try {
        await pushNotificationsRepository.savePushNotification({
          hostId, userId, deviceId: device.deviceId, fcmToken: token,
          notificationId: data.notificationId, notificationType: NotificationType.SYSTEM,
          action: NotificationAction.FORCE_LOGOUT, payload: data,
          status: success ? 'SENT' : 'FAILED', providerMessageId: messageId || null,
          provider: provider || null, failureReason: success ? null : 'Push delivery failed',
          sentAt: success ? DateTimeFormatUtil.getCurrentUnixTime() : null,
          deliveryMode: 'SILENT', priority: 'HIGH',
        });
      } catch (error: unknown) {
        logger.error('Failed to save force logout push log', {
          hostId, userId, deviceId: device.deviceId,
          errorType: error instanceof Error ? error.name : 'UnknownError',
        });
      }
    }

    const status = sent && failed ? 'PARTIAL' : sent ? 'SENT' : failed ? 'FAILED' : 'NO_DEVICE';
    return { status, sent, failed };
  }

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
