import { DataTypes, ModelAttributeColumnOptions } from 'sequelize';

type Columns = Record<string, ModelAttributeColumnOptions>;

const common = (): Columns => ({
  createdAt: { type: DataTypes.BIGINT, allowNull: false },
  updatedAt: { type: DataTypes.BIGINT, allowNull: true },
  isDeleted: { type: DataTypes.TINYINT, allowNull: false, defaultValue: 0 },
  deletedAt: { type: DataTypes.BIGINT, allowNull: true },
});

export const scheduledReportTypeColumns: Columns = {
  id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
  ...common(),
  reportType: { type: DataTypes.STRING(64), allowNull: false },
  templateName: { type: DataTypes.STRING(128), allowNull: false },
  languageCode: { type: DataTypes.STRING(32), allowNull: false },
  senderType: { type: DataTypes.STRING(16), allowNull: false },
  isEnabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
};

export const scheduledReportSettingsColumns: Columns = {
  id: { type: DataTypes.TINYINT, primaryKey: true },
  ...common(),
  platformHostId: { type: DataTypes.BIGINT, allowNull: false, references: { model: 'wd_hosts', key: 'id' } },
};
