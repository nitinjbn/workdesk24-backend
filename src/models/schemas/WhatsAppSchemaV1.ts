import { DataTypes, ModelAttributeColumnOptions } from 'sequelize';

// Immutable v1 table definitions used by the initial migration.

type Columns = Record<string, ModelAttributeColumnOptions>;

const common = (): Columns => ({
  id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
  createdAt: { type: DataTypes.BIGINT, allowNull: false },
  updatedAt: { type: DataTypes.BIGINT, allowNull: true },
  isDeleted: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 0 },
  deletedAt: { type: DataTypes.BIGINT, allowNull: true },
});

export const whatsAppConfigurationColumns: Columns = {
  ...common(),
  hostId: { type: DataTypes.BIGINT, allowNull: false, references: { model: 'wd_hosts', key: 'id' } },
  businessAccountId: { type: DataTypes.STRING(32), allowNull: false },
  phoneNumberId: { type: DataTypes.STRING(32), allowNull: false },
  displayPhoneNumber: { type: DataTypes.STRING(32), allowNull: false },
  accessTokenEncrypted: { type: DataTypes.TEXT, allowNull: false },
  tokenExpiresAt: { type: DataTypes.BIGINT, allowNull: true },
  apiVersion: { type: DataTypes.STRING(20), allowNull: false },
  connectionStatus: { type: DataTypes.STRING(24), allowNull: false },
  isEnabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
};

export const whatsAppTemplateColumns: Columns = {
  ...common(),
  hostId: { type: DataTypes.BIGINT, allowNull: false, references: { model: 'wd_hosts', key: 'id' } },
  configurationId: { type: DataTypes.BIGINT, allowNull: false },
  metaTemplateId: { type: DataTypes.STRING(64), allowNull: false },
  templateName: { type: DataTypes.STRING(128), allowNull: false },
  templateCategory: { type: DataTypes.STRING(32), allowNull: true },
  languageCode: { type: DataTypes.STRING(32), allowNull: false },
  headerType: { type: DataTypes.STRING(32), allowNull: true },
  bodyText: { type: DataTypes.TEXT, allowNull: true },
  footerText: { type: DataTypes.TEXT, allowNull: true },
  components: { type: DataTypes.JSON, allowNull: false },
  metaStatus: { type: DataTypes.STRING(32), allowNull: false },
  isEnabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
};

export const whatsAppTransactionColumns: Columns = {
  ...common(),
  hostId: { type: DataTypes.BIGINT, allowNull: false, references: { model: 'wd_hosts', key: 'id' } },
  configurationId: { type: DataTypes.BIGINT, allowNull: false },
  phoneNumberId: { type: DataTypes.STRING(32), allowNull: false },
  templateId: { type: DataTypes.BIGINT, allowNull: true },
  recipientPhone: { type: DataTypes.STRING(32), allowNull: false },
  recipientUserId: { type: DataTypes.BIGINT, allowNull: true, references: { model: 'wd_users', key: 'id' } },
  recipientType: { type: DataTypes.STRING(32), allowNull: true },
  messageType: { type: DataTypes.STRING(32), allowNull: false },
  purpose: { type: DataTypes.STRING(128), allowNull: false },
  referenceType: { type: DataTypes.STRING(64), allowNull: true },
  referenceId: { type: DataTypes.STRING(128), allowNull: true },
  messageBody: { type: DataTypes.JSON, allowNull: false },
  metaMessageId: { type: DataTypes.STRING(255), allowNull: true },
  status: { type: DataTypes.STRING(24), allowNull: false },
  statusEventAt: { type: DataTypes.BIGINT, allowNull: true },
  errorCode: { type: DataTypes.STRING(64), allowNull: true },
  errorMessage: { type: DataTypes.STRING(512), allowNull: true },
  isRetryable: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  sentAt: { type: DataTypes.BIGINT, allowNull: true },
  deliveredAt: { type: DataTypes.BIGINT, allowNull: true },
  readAt: { type: DataTypes.BIGINT, allowNull: true },
  failedAt: { type: DataTypes.BIGINT, allowNull: true },
};

export const whatsAppWebhookEventColumns: Columns = {
  ...common(),
  hostId: { type: DataTypes.BIGINT, allowNull: true, references: { model: 'wd_hosts', key: 'id' } },
  phoneNumberId: { type: DataTypes.STRING(32), allowNull: true },
  metaMessageId: { type: DataTypes.STRING(255), allowNull: true },
  eventType: { type: DataTypes.STRING(64), allowNull: false },
  eventKey: { type: DataTypes.STRING(64), allowNull: false },
  payload: { type: DataTypes.JSON, allowNull: false },
  processedAt: { type: DataTypes.BIGINT, allowNull: true },
};

