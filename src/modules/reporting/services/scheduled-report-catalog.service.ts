import { createConfiguredError } from '../../../shared/utils/error.util';
import repository, { ScheduledReportCatalogRepository } from '../repositories/scheduled-report-catalog.repository';

const reportTypes = ['BUSINESS_SUMMARY', 'ATTENDANCE', 'VISITS', 'ORDERS', 'TARGETS'] as const;
type Body = Record<string, unknown>;

function fail(message: string): never {
  throw createConfiguredError('SCHEDULED_REPORT_ERROR', message, 400, 'SCHEDULED_REPORT_ERROR');
}

export class ScheduledReportCatalogService {
  constructor(private readonly repo: ScheduledReportCatalogRepository = repository) {}

  list(enabledOnly: boolean) {
    return this.repo.list(enabledOnly);
  }

  async save(input: Body) {
    if (typeof input.reportType !== 'string' || !reportTypes.some((type) => type === input.reportType)) fail('Unsupported report type.');
    if (typeof input.templateName !== 'string' || !/^[a-z0-9_]{1,128}$/.test(input.templateName)) fail('Invalid template name.');
    if (typeof input.languageCode !== 'string' || !/^[a-z]{2,3}(?:_[A-Z]{2})?$/.test(input.languageCode)) fail('Invalid language code.');
    if (input.senderType !== 'HOST' && input.senderType !== 'WORKDESK24') fail('Invalid sender type.');
    if (typeof input.isEnabled !== 'boolean') fail('isEnabled must be a boolean.');
    await this.repo.save({
      reportType: input.reportType,
      templateName: input.templateName,
      languageCode: input.languageCode,
      senderType: input.senderType,
      isEnabled: input.isEnabled,
    });
    return { saved: true };
  }

  settings() {
    return this.repo.settings();
  }

  async savePlatformHost(input: Body) {
    if (typeof input.platformHostId !== 'number' || !Number.isSafeInteger(input.platformHostId) || input.platformHostId < 1) {
      fail('Invalid Workdesk24 host ID.');
    }
    await this.repo.savePlatformHost(input.platformHostId);
    return { saved: true };
  }
}

export default new ScheduledReportCatalogService();
