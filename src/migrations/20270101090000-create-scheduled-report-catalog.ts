import { QueryInterface } from 'sequelize';
import { scheduledReportSettingsColumns, scheduledReportTypeColumns } from '../models/schemas/ScheduledReportCatalogSchemaV1';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const tables = [
    ['wd_scheduled_report_types', scheduledReportTypeColumns],
    ['wd_scheduled_report_settings', scheduledReportSettingsColumns],
  ] as const;
  const existing: unknown[] = await queryInterface.showAllTables();
  const names = new Set(existing.map((value) => {
    if (typeof value === 'string') return value;
    if (value && typeof value === 'object' && 'tableName' in value && typeof value.tableName === 'string') return value.tableName;
    throw new Error('Invalid table metadata.');
  }));
  if (!names.has('wd_hosts')) throw new Error('Scheduled report catalog migration requires wd_hosts.');
  for (const [table, columns] of tables) {
    if (!names.has(table)) {
      await queryInterface.createTable(table, columns, { engine: 'InnoDB', charset: 'utf8mb4', collate: 'utf8mb4_bin' });
    } else {
      const actual = await queryInterface.describeTable(table);
      if (Object.keys(columns).some((column) => !actual[column])) throw new Error(`Existing table ${table} has an incompatible schema.`);
    }
  }
  const indexes = await queryInterface.showIndex('wd_scheduled_report_types');
  if (!Array.isArray(indexes)) throw new Error('Invalid index metadata for scheduled report types.');
  if (!indexes.some((index) => index.name === 'uq_scheduled_report_type')) {
    await queryInterface.addIndex('wd_scheduled_report_types', ['reportType'], { name: 'uq_scheduled_report_type', unique: true });
  }
}

export async function down(): Promise<void> {
  throw new Error('Cannot automatically remove scheduled report configuration.');
}
