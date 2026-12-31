import { DataTypes, ModelAttributeColumnOptions } from 'sequelize';
import { reportExecutionColumns } from './ScheduledReportExecutionSchemaV1';

export const reportMessageParametersColumn: ModelAttributeColumnOptions = {
  type: DataTypes.JSON,
  allowNull: true,
};

export const reportExecutionColumnsV2 = {
  ...reportExecutionColumns,
  messageParameters: reportMessageParametersColumn,
};
