import { Sequelize } from 'sequelize';
import {
  whatsAppConfigurationColumns,
  whatsAppTemplateColumns,
  whatsAppTransactionColumns,
  whatsAppWebhookEventColumns,
} from './WhatsAppSchemaV1';
import { whatsAppTransactionSenderHostIdColumn } from './WhatsAppSchemaV2';

export function initWhatsAppModels(sequelize: Sequelize) {
  const options = (tableName: string) => ({ tableName, timestamps: false });
  return {
    WhatsAppConfiguration: sequelize.define('WhatsAppConfiguration', whatsAppConfigurationColumns, {
      ...options('wd_whatsapp_configurations'),
      defaultScope: { attributes: { exclude: ['accessTokenEncrypted'] } },
    }),
    WhatsAppTemplate: sequelize.define('WhatsAppTemplate', whatsAppTemplateColumns, options('wd_whatsapp_templates')),
    WhatsAppTransaction: sequelize.define('WhatsAppTransaction', {
      ...whatsAppTransactionColumns,
      senderHostId: whatsAppTransactionSenderHostIdColumn,
    }, options('wd_whatsapp_transactions')),
    WhatsAppWebhookEvent: sequelize.define('WhatsAppWebhookEvent', whatsAppWebhookEventColumns, options('wd_whatsapp_webhook_events')),
  };
}
