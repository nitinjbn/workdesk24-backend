import { QueryInterface } from 'sequelize';
import { reportExecutionAttemptColumns, reportExecutionColumns, reportRecipientColumns, reportScheduleColumns } from '../models/schemas/ScheduledReportExecutionSchemaV1';

async function addIndex(queryInterface: QueryInterface, table: string, fields: string[], name: string, unique = false) {
  const indexes = await queryInterface.showIndex(table);
  if (!Array.isArray(indexes)) throw new Error(`Invalid index metadata for ${table}.`);
  if (!indexes.some((index) => index.name === name)) await queryInterface.addIndex(table, fields, { name, unique });
}

async function addConstraint(queryInterface: QueryInterface, table: string, name: string, sql: string) {
  const [rows] = await queryInterface.sequelize.query(
    'SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS ' +
      'WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=:table AND CONSTRAINT_NAME=:name',
    { replacements: { table, name } }
  );
  if (rows.length === 0) await queryInterface.sequelize.query(sql);
}

export async function up(queryInterface: QueryInterface): Promise<void> {
  const tables = [
    ['wd_report_schedules', reportScheduleColumns],
    ['wd_report_schedule_recipients', reportRecipientColumns],
    ['wd_report_executions', reportExecutionColumns],
    ['wd_report_execution_attempts', reportExecutionAttemptColumns],
  ] as const;
  const existing: unknown[] = await queryInterface.showAllTables();
  const names = new Set(existing.map((value) => {
    if (typeof value === 'string') return value;
    if (value && typeof value === 'object' && 'tableName' in value && typeof value.tableName === 'string') return value.tableName;
    throw new Error('Invalid table metadata.');
  }));
  for (const required of ['wd_hosts', 'wd_users', 'wd_scheduled_report_types']) {
    if (!names.has(required)) throw new Error(`Scheduled report migration requires ${required}.`);
  }
  for (const [table, columns] of tables) {
    if (!names.has(table)) {
      await queryInterface.createTable(table, columns, { engine: 'InnoDB', charset: 'utf8mb4', collate: 'utf8mb4_bin' });
    } else {
      const actual = await queryInterface.describeTable(table);
      if (Object.keys(columns).some((column) => !actual[column])) throw new Error(`Existing table ${table} has an incompatible schema.`);
    }
  }
  await addIndex(queryInterface, 'wd_report_schedules', ['hostId', 'id'], 'uq_report_schedule_host_id', true);
  await addIndex(queryInterface, 'wd_report_schedules', ['isDeleted', 'isEnabled', 'nextRunAt'], 'idx_report_schedule_due');
  await addIndex(queryInterface, 'wd_report_schedule_recipients', ['hostId', 'scheduleId', 'id'], 'uq_report_recipient_host_schedule_id', true);
  await addIndex(queryInterface, 'wd_report_schedule_recipients', ['hostId', 'scheduleId', 'isDeleted', 'isEnabled'], 'idx_report_recipient_schedule');
  await addIndex(queryInterface, 'wd_report_executions', ['scheduleId', 'scheduledFor', 'recipientId'], 'uq_report_execution_occurrence', true);
  await addIndex(queryInterface, 'wd_report_executions', ['hostId', 'id'], 'uq_report_execution_host_id', true);
  await addIndex(queryInterface, 'wd_report_executions', ['hostId', 'scheduleId', 'scheduledFor'], 'idx_report_execution_host_schedule');
  await addIndex(queryInterface, 'wd_report_executions', ['status', 'nextRetryAt', 'id'], 'idx_report_execution_status_retry');
  await addIndex(queryInterface, 'wd_report_executions', ['scheduledFor'], 'idx_report_execution_scheduled');
  await addIndex(queryInterface, 'wd_report_executions', ['whatsappTransactionId'], 'uq_report_execution_whatsapp', true);
  await addIndex(queryInterface, 'wd_report_execution_attempts', ['executionId', 'attemptNumber'], 'uq_report_execution_attempt', true);
  await addIndex(queryInterface, 'wd_report_execution_attempts', ['hostId', 'executionId'], 'idx_report_attempt_host_execution');
  await addIndex(queryInterface, 'wd_report_execution_attempts', ['whatsappTransactionId'], 'uq_report_attempt_whatsapp', true);
  await addConstraint(queryInterface, 'wd_report_schedules', 'fk_report_schedule_type',
    'ALTER TABLE wd_report_schedules ADD CONSTRAINT fk_report_schedule_type FOREIGN KEY (reportType) ' +
    'REFERENCES wd_scheduled_report_types (reportType) ON DELETE RESTRICT ON UPDATE RESTRICT');
  await addConstraint(queryInterface, 'wd_report_schedule_recipients', 'fk_report_recipient_schedule',
    'ALTER TABLE wd_report_schedule_recipients ADD CONSTRAINT fk_report_recipient_schedule FOREIGN KEY (hostId,scheduleId) ' +
    'REFERENCES wd_report_schedules (hostId,id) ON DELETE RESTRICT ON UPDATE RESTRICT');
  await addConstraint(queryInterface, 'wd_report_executions', 'fk_report_execution_recipient',
    'ALTER TABLE wd_report_executions ADD CONSTRAINT fk_report_execution_recipient FOREIGN KEY (hostId,scheduleId,recipientId) ' +
    'REFERENCES wd_report_schedule_recipients (hostId,scheduleId,id) ON DELETE RESTRICT ON UPDATE RESTRICT');
  await addConstraint(queryInterface, 'wd_report_execution_attempts', 'fk_report_attempt_execution',
    'ALTER TABLE wd_report_execution_attempts ADD CONSTRAINT fk_report_attempt_execution FOREIGN KEY (hostId,executionId) ' +
    'REFERENCES wd_report_executions (hostId,id) ON DELETE RESTRICT ON UPDATE RESTRICT');
}

export async function down(): Promise<void> {
  throw new Error('Cannot automatically remove scheduled report configuration or execution history.');
}
