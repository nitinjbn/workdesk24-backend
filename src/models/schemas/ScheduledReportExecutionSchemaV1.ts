import { DataTypes, ModelAttributeColumnOptions } from 'sequelize';

type Columns = Record<string, ModelAttributeColumnOptions>;

const common = (): Columns => ({
  id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
  createdAt: { type: DataTypes.BIGINT, allowNull: false },
  updatedAt: { type: DataTypes.BIGINT, allowNull: true },
  isDeleted: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 0 },
  deletedAt: { type: DataTypes.BIGINT, allowNull: true },
});

export const reportScheduleColumns: Columns = {
  ...common(),
  hostId: { type: DataTypes.BIGINT, allowNull: false, references: { model: 'wd_hosts', key: 'id' } },
  reportType: { type: DataTypes.STRING(64), allowNull: false },
  frequency: { type: DataTypes.STRING(16), allowNull: false },
  scheduleTime: { type: DataTypes.STRING(5), allowNull: false },
  timeZone: { type: DataTypes.STRING(64), allowNull: false },
  dayOfWeek: { type: DataTypes.TINYINT, allowNull: true },
  dayOfMonth: { type: DataTypes.TINYINT, allowNull: true },
  reportFilters: { type: DataTypes.JSON, allowNull: false },
  isEnabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  nextRunAt: { type: DataTypes.BIGINT, allowNull: false },
  lastRunAt: { type: DataTypes.BIGINT, allowNull: true },
  createdByUserId: { type: DataTypes.BIGINT, allowNull: false, references: { model: 'wd_users', key: 'id' } },
};

export const reportRecipientColumns: Columns = {
  ...common(),
  hostId: { type: DataTypes.BIGINT, allowNull: false, references: { model: 'wd_hosts', key: 'id' } },
  scheduleId: { type: DataTypes.BIGINT, allowNull: false },
  recipientUserId: { type: DataTypes.BIGINT, allowNull: true, references: { model: 'wd_users', key: 'id' } },
  recipientName: { type: DataTypes.STRING(200), allowNull: true },
  recipientPhone: { type: DataTypes.STRING(32), allowNull: false },
  isEnabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
};

export const reportExecutionColumns: Columns = {
  ...common(),
  hostId: { type: DataTypes.BIGINT, allowNull: false, references: { model: 'wd_hosts', key: 'id' } },
  scheduleId: { type: DataTypes.BIGINT, allowNull: false },
  recipientId: { type: DataTypes.BIGINT, allowNull: false },
  scheduledFor: { type: DataTypes.BIGINT, allowNull: false },
  reportPeriodStart: { type: DataTypes.BIGINT, allowNull: false },
  reportPeriodEnd: { type: DataTypes.BIGINT, allowNull: false },
  reportType: { type: DataTypes.STRING(64), allowNull: false },
  reportFilters: { type: DataTypes.JSON, allowNull: false },
  timeZone: { type: DataTypes.STRING(64), allowNull: false },
  createdByUserId: { type: DataTypes.BIGINT, allowNull: false },
  recipientUserId: { type: DataTypes.BIGINT, allowNull: true },
  recipientName: { type: DataTypes.STRING(200), allowNull: true },
  recipientPhone: { type: DataTypes.STRING(32), allowNull: false },
  templateName: { type: DataTypes.STRING(128), allowNull: false },
  languageCode: { type: DataTypes.STRING(32), allowNull: false },
  senderType: { type: DataTypes.STRING(16), allowNull: false },
  senderHostId: { type: DataTypes.BIGINT, allowNull: false },
  messageText: { type: DataTypes.TEXT, allowNull: true },
  status: { type: DataTypes.STRING(24), allowNull: false, defaultValue: 'PENDING' },
  attemptCount: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  processingStartedAt: { type: DataTypes.BIGINT, allowNull: true },
  workerId: { type: DataTypes.STRING(128), allowNull: true },
  nextRetryAt: { type: DataTypes.BIGINT, allowNull: true },
  whatsappTransactionId: { type: DataTypes.BIGINT, allowNull: true },
  sentAt: { type: DataTypes.BIGINT, allowNull: true },
  deliveredAt: { type: DataTypes.BIGINT, allowNull: true },
  readAt: { type: DataTypes.BIGINT, allowNull: true },
  failedAt: { type: DataTypes.BIGINT, allowNull: true },
  errorMessage: { type: DataTypes.TEXT, allowNull: true },
};

export const reportExecutionAttemptColumns: Columns = {
  ...common(),
  hostId: { type: DataTypes.BIGINT, allowNull: false, references: { model: 'wd_hosts', key: 'id' } },
  executionId: { type: DataTypes.BIGINT, allowNull: false },
  attemptNumber: { type: DataTypes.INTEGER, allowNull: false },
  workerId: { type: DataTypes.STRING(128), allowNull: false },
  status: { type: DataTypes.STRING(24), allowNull: false },
  startedAt: { type: DataTypes.BIGINT, allowNull: false },
  finishedAt: { type: DataTypes.BIGINT, allowNull: true },
  whatsappTransactionId: { type: DataTypes.BIGINT, allowNull: true },
  errorMessage: { type: DataTypes.TEXT, allowNull: true },
};
