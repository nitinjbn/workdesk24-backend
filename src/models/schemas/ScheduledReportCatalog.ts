import { Sequelize } from 'sequelize';
import { scheduledReportSettingsColumns, scheduledReportTypeColumns } from './ScheduledReportCatalogSchemaV1';

export function initScheduledReportCatalogModels(sequelize: Sequelize) {
  const options = (tableName: string) => ({ tableName, timestamps: false });
  return {
    ScheduledReportType: sequelize.define('ScheduledReportType', scheduledReportTypeColumns, options('wd_scheduled_report_types')),
    ScheduledReportSettings: sequelize.define('ScheduledReportSettings', scheduledReportSettingsColumns, options('wd_scheduled_report_settings')),
  };
}
