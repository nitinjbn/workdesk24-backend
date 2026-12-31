import { registerMaintenanceSchedulers } from './maintenance.scheduler';
import { registerReportSchedulers } from './report.scheduler';

export async function registerAllSchedulers(): Promise<void> {
  await registerMaintenanceSchedulers();
  await registerReportSchedulers();
}