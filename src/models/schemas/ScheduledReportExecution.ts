import { Sequelize } from 'sequelize';
import { reportExecutionAttemptColumns, reportRecipientColumns, reportScheduleColumns } from './ScheduledReportExecutionSchemaV1';
import { reportExecutionColumnsV2 } from './ScheduledReportExecutionSchemaV2';

export function initScheduledReportExecutionModels(sequelize: Sequelize) {
  const options = (tableName: string) => ({ tableName, timestamps: false });
  return {
    ReportSchedule: sequelize.define('ReportSchedule', reportScheduleColumns, options('wd_report_schedules')),
    ReportScheduleRecipient: sequelize.define('ReportScheduleRecipient', reportRecipientColumns, options('wd_report_schedule_recipients')),
    ReportExecution: sequelize.define('ReportExecution', reportExecutionColumnsV2, options('wd_report_executions')),
    ReportExecutionAttempt: sequelize.define('ReportExecutionAttempt', reportExecutionAttemptColumns, options('wd_report_execution_attempts')),
  };
}
