import { DataTypes, ModelAttributeColumnOptions } from 'sequelize';

export const whatsAppTransactionSenderHostIdColumn: ModelAttributeColumnOptions = {
  type: DataTypes.BIGINT,
  allowNull: false,
};
