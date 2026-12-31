import type { Job } from 'bullmq';

import { PROCESSOR_NAMES } from '../constants/processor-names.constant';
import type { JobPayload } from '../interfaces/background-job.interface';
import type { BaseProcessor } from '../interfaces/processor.interface';
import scheduledReports from '../../../modules/reporting/services/scheduled-report-worker.service';

export class ReportProcessor implements BaseProcessor<JobPayload, unknown> {
	public readonly id = PROCESSOR_NAMES.REPORT;

	public async process(job: Job<JobPayload, unknown, string>): Promise<unknown> {
		if (job.name !== 'process-scheduled-reports') throw new Error(`Unknown report job: ${job.name}`);
		if (process.env.SCHEDULED_REPORTS_ENABLED !== 'true' || process.env.WHATSAPP_ENABLED !== 'true') {
			throw new Error('Scheduled report processing is disabled.');
		}
		return scheduledReports.run();
	}
}

export const reportProcessor = new ReportProcessor();
