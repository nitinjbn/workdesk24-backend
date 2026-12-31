export type NotificationChannel = 'EMAIL' | 'SMS' | 'PUSH' | 'WHATSAPP';

export interface NotificationResult {
  success: boolean;
  messageId?: string;
  provider?: string;
  error?: string;
  transactionId?: number;
  status?: string;
}

export interface WhatsAppTemplateNotificationPayload {
  hostId: number;
  recipientPhone: string;
  templateName: string;
  languageCode: string;
  parameters: string[] | Record<string, string>;
  purpose: string;
  recipientUserId?: number;
  recipientType?: string;
  referenceType?: string;
  referenceId?: string;
}

export interface NotificationRequest<TPayload = unknown> {
  channel: NotificationChannel;
  payload: TPayload;
}

export interface OtpEmailPayload {
  to: string;
  otpCode: string;
  appName: string;
  purpose: string;
  expiryMinutes: number;
}

export interface InquiryEmailPayload {
  to: string;
  name: string;
  email: string;
  mobile: string;
  countryIsoCode: string;
  message: string;
  source: string;
}

export interface OtpPushPayload {
  token: string;
  data: Record<string, string>;
}
