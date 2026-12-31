import { QueryInterface } from 'sequelize';
import { reportMessageParametersColumn } from '../models/schemas/ScheduledReportExecutionSchemaV2';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const columns = await queryInterface.describeTable('wd_report_executions');
  if (!columns.messageParameters) {
    await queryInterface.addColumn('wd_report_executions', 'messageParameters', reportMessageParametersColumn);
  }
}

export async function down(): Promise<void> {
  throw new Error('Cannot automatically remove scheduled report message snapshots.');
}
