import { reportQueue } from '../queues/report.queue';

export async function registerReportSchedulers(): Promise<void> {
  if (process.env.SCHEDULED_REPORTS_ENABLED !== 'true' || process.env.WHATSAPP_ENABLED !== 'true') {
    await reportQueue.removeJobScheduler('process-scheduled-reports');
    console.log('[Scheduler] Scheduled reports disabled: WHATSAPP_ENABLED and SCHEDULED_REPORTS_ENABLED must both be true.');
    return;
  }
  await reportQueue.upsertJobScheduler(
    'process-scheduled-reports',
    { pattern: '*/15 * * * *', tz: 'UTC' },
    {
      name: 'process-scheduled-reports',
      data: {},
      opts: {
        attempts: 1,
        removeOnComplete: { age: 24 * 60 * 60, count: 100 },
        removeOnFail: { age: 7 * 24 * 60 * 60, count: 1000 },
      },
    }
  );
  console.log('[Scheduler] Registered: process-scheduled-reports');
}
