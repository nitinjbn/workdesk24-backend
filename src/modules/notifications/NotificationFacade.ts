import emailService from './channels/email/EmailService';
import pushService from './channels/push/PushService';
import whatsappService from './channels/whatsapp/whatsapp.service';
import {
  NotificationRequest,
  NotificationResult,
  OtpEmailPayload,
  OtpPushPayload,
  WhatsAppTemplateNotificationPayload,
} from './types/notification.types';

function isWhatsAppPayload(value: unknown): value is WhatsAppTemplateNotificationPayload {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    'hostId' in value && typeof value.hostId === 'number';
}

class NotificationFacade {
  async send(request: NotificationRequest): Promise<NotificationResult> {
    switch (request.channel) {
      case 'EMAIL':
        return emailService.send(request.payload as any);
      case 'SMS':
        return {
          success: false,
          error: `${request.channel} channel is not implemented yet`,
        };
      case 'PUSH':
        return pushService.send(request.payload as any);
      case 'WHATSAPP':
        if (!isWhatsAppPayload(request.payload)) {
          return { success: false, error: 'A WhatsApp notification payload with hostId is required.' };
        }
        return this.sendWhatsAppTemplateMessage(request.payload);
      default:
        return {
          success: false,
          error: 'Unsupported notification channel',
        };
    }
  }

  async sendWhatsAppTemplateMessage(payload: WhatsAppTemplateNotificationPayload): Promise<NotificationResult> {
    const { hostId, ...message } = payload;
    const result = await whatsappService.sendTemplateMessage(hostId, message);
    return {
      success: result.status === 'SENT',
      transactionId: result.transactionId,
      status: result.status,
      provider: 'META_WHATSAPP',
      ...('metaMessageId' in result ? { messageId: result.metaMessageId } : { error: 'Message was not confirmed; inspect the transaction before retrying.' }),
    };
  }

  async sendAuthOtpEmail(payload: OtpEmailPayload): Promise<NotificationResult> {
    //console.log("################ NotificationFacade.sendAuthOtpEmail called with payload:", payload);
    return emailService.sendAuthOtpEmail(payload);
  }

  async sendAuthOtpPush(payload: OtpPushPayload): Promise<NotificationResult> {
    return pushService.sendAuthOtpPush(payload);
  }

  async sendSubmittedInquiryEmailToSalesTeam(payload: any): Promise<NotificationResult> {
    return emailService.sendSubmittedInquiryEmailToSalesTeam(payload);
  }
}

export default new NotificationFacade();
