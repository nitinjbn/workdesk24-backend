import { logger } from '../../../config/database';
import repository, { ScheduledReportDiscoveryRepository } from '../repositories/scheduled-report-discovery.repository';

export class ScheduledReportDiscoveryService {
  constructor(private readonly repo: ScheduledReportDiscoveryRepository = repository) {}

  async discover(now = Math.floor(Date.now() / 1000), limit = 100, reportTypes?: string[]) {
    const keys = await this.repo.dueScheduleKeys(now, limit, reportTypes);
    let advanced = 0;
    let failed = 0;
    for (const key of keys) {
      try {
        if (await this.repo.discoverOne(Number(key.hostId), Number(key.id), now, reportTypes)) advanced += 1;
      } catch (error) {
        failed += 1;
        logger.error('Scheduled report discovery failed.', {
          hostId: Number(key.hostId), scheduleId: Number(key.id),
          errorType: error instanceof Error ? error.name : 'UnknownError',
        });
      }
    }
    return { examined: keys.length, advanced, failed };
  }
}

export default new ScheduledReportDiscoveryService();
