import type { WhatsAppStatus } from './whatsapp-webhook.util';

export interface WhatsAppConfiguration {
  id: number;
  hostId: number;
  businessAccountId: string;
  phoneNumberId: string;
  displayPhoneNumber: string;
  accessTokenEncrypted: string;
  tokenExpiresAt: number | null;
  apiVersion: string;
  connectionStatus: string;
  isEnabled: number | boolean;
}

export interface WhatsAppTemplate {
  id: number;
  hostId: number;
  configurationId: number;
  metaTemplateId: string;
  templateName: string;
  templateCategory: string | null;
  languageCode: string;
  headerType: string | null;
  bodyText: string | null;
  footerText: string | null;
  components: unknown;
  metaStatus: string;
  isEnabled: number | boolean;
}

export interface WhatsAppTransaction {
  id: number;
  hostId: number;
  senderHostId?: number;
  configurationId: number;
  phoneNumberId: string;
  templateId: number | null;
  recipientPhone: string;
  recipientUserId: number | null;
  recipientType: string | null;
  messageType: string;
  purpose: string;
  referenceType: string | null;
  referenceId: string | null;
  messageBody: unknown;
  metaMessageId: string | null;
  status: WhatsAppStatus;
  statusEventAt?: number | null;
  errorCode: string | null;
  errorMessage: string | null;
  isRetryable: number | boolean;
  sentAt: number | null;
  deliveredAt: number | null;
  readAt: number | null;
  failedAt: number | null;
  createdAt: number;
}
