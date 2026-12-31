import { Job } from 'bullmq';
import { apiLogService } from '../../../modules/schedulers/maintenance/services/api-log.service';
import { activityLogService } from '../../../modules/schedulers/maintenance/services/activity-log.service';
import { gpsHistoryService } from '../../../modules/schedulers/maintenance/services/gps-history.service';
import beatPlanGenerationService from '../../../modules/staff/services/beat-plan-generation.service';
import { PROCESSOR_NAMES } from '../constants/processor-names.constant';
import type { JobPayload } from '../interfaces/background-job.interface';
import type { BaseProcessor } from '../interfaces/processor.interface';
import whatsappWebhookService from '../../../modules/notifications/channels/whatsapp/whatsapp-webhook.service';

interface MaintenanceProcessorResult {
  readonly acknowledged: true;
  readonly handled: 'ensure-api-log-partition' | 'ensure-activity-log-partition' | 'ensure-gps-history-partition' | 'generate-beat-plans' | 'process-whatsapp-webhooks';
}

export class MaintenanceProcessor implements BaseProcessor<JobPayload, MaintenanceProcessorResult> {
  public readonly id = PROCESSOR_NAMES.MAINTENANCE;

  public async process(job: Job<JobPayload, MaintenanceProcessorResult, string>): Promise<MaintenanceProcessorResult> {
    switch (job.name) {
      case 'ensure-api-log-partition':
        await apiLogService.ensureNextPartition();
        return {
          acknowledged: true,
          handled: 'ensure-api-log-partition',
        };

      case 'ensure-activity-log-partition':
        await activityLogService.ensureNextPartition();
        return {
          acknowledged: true,
          handled: 'ensure-activity-log-partition',
        };

      case 'ensure-gps-history-partition':
        await gpsHistoryService.ensureNextPartition();
        return {
          acknowledged: true,
          handled: 'ensure-gps-history-partition',
        };

      case 'generate-beat-plans':
        await beatPlanGenerationService.generateAll();
        return {
          acknowledged: true,
          handled: 'generate-beat-plans',
        };

      case 'process-whatsapp-webhooks':
        if (process.env.WHATSAPP_ENABLED !== 'true') throw new Error('WhatsApp webhook processing is disabled.');
        for (let batch = 0; batch < 10; batch += 1) {
          if (await whatsappWebhookService.processPending(100) < 100) break;
        }
        return { acknowledged: true, handled: 'process-whatsapp-webhooks' };

      default:
        throw new Error(
          `Unknown maintenance job: ${job.name}`,
        );
    }
  }
}

export const maintenanceProcessor = new MaintenanceProcessor();

export async function processMaintenanceJob(
  job: Job,
): Promise<void> {
  await maintenanceProcessor.process(job as Job<JobPayload, MaintenanceProcessorResult, string>);
}