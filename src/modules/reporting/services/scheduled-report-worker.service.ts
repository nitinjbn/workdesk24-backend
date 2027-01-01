import { ConnectionError, DatabaseError } from 'sequelize';
import { logger } from '../../../config/database';
import whatsapp, { WhatsAppService } from '../../notifications/channels/whatsapp/whatsapp.service';
import executions, {
  type ClaimedReportExecution,
  ScheduledReportExecutionRepository,
} from '../repositories/scheduled-report-execution.repository';
import businessSummary, { ScheduledBusinessSummaryService } from './scheduled-business-summary.service';
import discovery, { ScheduledReportDiscoveryService } from './scheduled-report-discovery.service';

const LEASE_SECONDS = 300;
const MAX_ATTEMPTS = 3;
const REPORTS: Record<string, { names: readonly string[]; title: string; labels: readonly string[] }> = {
  BUSINESS_SUMMARY: {
    names: ['company_name', 'report_date', 'employees_present', 'visits_completed', 'new_customers', 'orders_taken', 'order_amount'],
    title: 'Business', labels: ['Employees present', 'Visits completed', 'New customers', 'Orders taken', 'Total order amount'],
  },
  ATTENDANCE: {
    names: ['company_name', 'report_date', 'employees_present'],
    title: 'Attendance', labels: ['Employees present'],
  },
  VISITS: {
    names: ['company_name', 'report_date', 'visits_completed'],
    title: 'Visits', labels: ['Visits completed'],
  },
  ORDERS: {
    names: ['company_name', 'report_date', 'orders_taken', 'order_amount'],
    title: 'Orders', labels: ['Orders taken', 'Total order amount'],
  },
};
const REPORT_TYPES = Object.keys(REPORTS);
const SAFE_FAILURE_REASONS = new Set([
  'Invalid stored scheduled report data.',
  'Invalid stored scheduled report parameters.',
  'Scheduled report template has no body.',
  'Scheduled report template parameters do not match the report.',
  'Unsupported scheduled report type.',
  'Unsupported scheduled report filters.',
  'Stored scheduled report message is missing.',
  'Stored scheduled report parameters are missing.',
  'Scheduled report claim expired during generation.',
  'Scheduled report template was not found.',
  'Invalid stored scheduled report count.',
  'Invalid stored scheduled report amount.',
  'Report host has no company name.',
  'Report host not found.',
  'Invalid scheduled report period or host.',
  'WhatsApp integration is not enabled.',
  'Recipient phone must use international E.164 format.',
  'Invalid recipient phone.',
  'An enabled, approved WhatsApp template is required.',
  'Recipient user not found.',
  'WhatsApp configuration not found.',
  'WhatsApp configuration is not connected and enabled.',
  'WhatsApp access token has expired.',
  'WHATSAPP_ENCRYPTION_KEY must be a base64-encoded 32-byte key.',
  'A valid host ID is required for WhatsApp credentials.',
  'A WhatsApp access token is required.',
  'Invalid encrypted WhatsApp credential.',
  'Stored template components are invalid.',
  'Invalid stored WhatsApp JSON.',
  'This template requires an unsupported header parameter.',
  'This template requires unsupported button parameters.',
  'Unsupported or mixed template BODY parameters.',
  'Named parameters must be an object of text values.',
  'Body parameters do not match the template.',
  'Parameters must be an array of text values.',
  'Scheduled report claim is no longer eligible to send.',
  'Scheduled report send does not match the execution snapshot.',
  'Scheduled report claim changed during send preparation.',
  'Scheduled report attempt was not found.',
  'WhatsApp transaction does not match the scheduled report claim.',
  'Scheduled report retry does not match its previous transaction.',
  'This message is no longer eligible for retry.',
]);

type ProcessingStage = 'validation' | 'generation' | 'snapshot' | 'template lookup' | 'template parameters' | 'WhatsApp submission' | 'failure persistence';

function failureDetails(error: unknown, stage: ProcessingStage): { reason: string; errorType: string } {
  if (error instanceof DatabaseError || error instanceof ConnectionError) {
    const original = error.original;
    const code = 'code' in original && typeof original.code === 'string' && /^ER_[A-Z0-9_]{1,60}$/.test(original.code)
      ? ` (${original.code})` : '';
    const connection = error instanceof ConnectionError;
    return { reason: `${stage}: database ${connection ? 'connection ' : ''}error${code}.`, errorType: connection ? 'SequelizeConnectionError' : 'SequelizeDatabaseError' };
  }
  if (error instanceof SyntaxError && stage === 'validation') {
    return { reason: `${stage}: invalid stored JSON.`, errorType: 'SyntaxError' };
  }
  if (error instanceof Error && SAFE_FAILURE_REASONS.has(error.message)) {
    return { reason: `${stage}: ${error.message}`, errorType: 'Error' };
  }
  return { reason: `${stage}: unexpected error; details withheld to protect sensitive data.`, errorType: error instanceof Error ? 'Error' : 'UnknownError' };
}

function storedObject(value: unknown): Record<string, unknown> {
  const parsed: unknown = typeof value === 'string' ? JSON.parse(value) : value;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid stored scheduled report data.');
  }
  return parsed as Record<string, unknown>;
}

function readParameters(value: unknown, names: readonly string[]): Record<string, string> {
  const record = storedObject(value);
  if (Object.keys(record).length !== names.length ||
      names.some((name) => typeof record[name] !== 'string')) {
    throw new Error('Invalid stored scheduled report parameters.');
  }
  return Object.fromEntries(names.map((name) => [name, record[name] as string]));
}

function templateParameters(body: string | null, parameters: Record<string, string>, expected: readonly string[]): string[] | Record<string, string> {
  if (typeof body !== 'string') throw new Error('Scheduled report template has no body.');
  const names = [...body.matchAll(/\{\{([^{}]+)\}\}/g)].map((match) => match[1]);
  const unique = [...new Set(names)];
  if (unique.length !== expected.length) throw new Error('Scheduled report template parameters do not match the report.');
  if (unique.every((name) => expected.includes(name))) return parameters;
  if (unique.every((name) => /^\d+$/.test(name) && Number(name) >= 1 && Number(name) <= expected.length)) {
    return expected.map((name) => parameters[name]);
  }
  throw new Error('Scheduled report template parameters do not match the report.');
}

export class ScheduledReportWorkerService {
  constructor(
    private readonly repo: ScheduledReportExecutionRepository = executions,
    private readonly generator: ScheduledBusinessSummaryService = businessSummary,
    private readonly sender: WhatsAppService = whatsapp,
    private readonly scheduler: ScheduledReportDiscoveryService = discovery,
    private readonly clock: () => number = () => Math.floor(Date.now() / 1000)
  ) {}

  async run(limit = 100) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error('Invalid scheduled report batch limit.');
    const discovered = await this.scheduler.discover(this.clock(), limit, REPORT_TYPES);
    let recovered = 0;
    for (; recovered < limit; recovered += 1) {
      if (!await this.repo.recoverStaleSending(this.clock(), LEASE_SECONDS)) break;
    }
    let processed = 0;
    for (; processed < limit; processed += 1) {
      const execution = await this.repo.claimNext(this.clock(), LEASE_SECONDS, MAX_ATTEMPTS, REPORT_TYPES);
      if (!execution) break;
      await this.process(execution);
    }
    return { discovered, recovered, processed };
  }

  private async process(execution: ClaimedReportExecution): Promise<void> {
    const startedAt = this.clock();
    let stage: ProcessingStage = 'validation';
    const context = {
      hostId: execution.hostId,
      scheduleId: Number(execution.scheduleId),
      executionId: execution.id,
      reportType: execution.reportType,
      recipientId: Number(execution.recipientId),
    };
    try {
      const report = REPORTS[execution.reportType];
      if (!report) throw new Error('Unsupported scheduled report type.');
      if (Object.keys(storedObject(execution.reportFilters)).length) throw new Error('Unsupported scheduled report filters.');
      let parameters: Record<string, string>;
      if (execution.messageParameters !== null && execution.messageParameters !== undefined) {
        if (typeof execution.messageText !== 'string') throw new Error('Stored scheduled report message is missing.');
        parameters = readParameters(execution.messageParameters, report.names);
      } else {
        if (execution.messageText !== null) throw new Error('Stored scheduled report parameters are missing.');
        stage = 'generation';
        const generated = await this.generator.generate({
          hostId: execution.hostId,
          reportPeriodStart: Number(execution.reportPeriodStart),
          reportPeriodEnd: Number(execution.reportPeriodEnd),
          timeZone: execution.timeZone,
        });
        parameters = Object.fromEntries(report.names.map((name) => [name, generated.parameters[name as keyof typeof generated.parameters]]));
        const messageText = execution.reportType === 'BUSINESS_SUMMARY' ? generated.messageText : [
          `Hi ${parameters.company_name},`,
          `${report.title} report for ${parameters.report_date}:`,
          ...report.labels.map((label, index) => `${label}: ${parameters[report.names[index + 2]]}`),
        ].join('\n');
        stage = 'snapshot';
        if (!await this.repo.storeGenerated(execution, messageText, parameters, this.clock(), LEASE_SECONDS)) {
          throw new Error('Scheduled report claim expired during generation.');
        }
      }
      stage = 'template lookup';
      const templates = await this.sender.listTemplates(Number(execution.senderHostId), {
        templateName: execution.templateName, languageCode: execution.languageCode,
      });
      if (templates.length !== 1) throw new Error('Scheduled report template was not found.');
      stage = 'template parameters';
      const messageParameters = templateParameters(templates[0].bodyText, parameters, report.names);
      stage = 'WhatsApp submission';
      const result = await this.sender.sendScheduledReport({
        hostId: execution.hostId,
        senderHostId: Number(execution.senderHostId),
        executionId: execution.id,
        workerId: execution.workerId,
        leaseSeconds: LEASE_SECONDS,
        recipientPhone: execution.recipientPhone,
        recipientUserId: execution.recipientUserId === null ? null : Number(execution.recipientUserId),
        templateName: execution.templateName,
        languageCode: execution.languageCode,
        parameters: messageParameters,
        previousTransactionId: execution.whatsappTransactionId === null ? null : Number(execution.whatsappTransactionId),
      });
      logger.info('Scheduled report submission processed.', {
        ...context, transactionId: result.transactionId, status: result.status, durationSeconds: this.clock() - startedAt,
      });
    } catch (error) {
      const now = this.clock();
      const nextRetryAt = execution.attemptCount < MAX_ATTEMPTS ? now + 60 * 2 ** (execution.attemptCount - 1) : null;
      const details = failureDetails(error, stage);
      let failed: boolean;
      try {
        failed = await this.repo.failProcessing(execution, details.reason, now, nextRetryAt);
      } catch (persistenceError) {
        const persistenceDetails = failureDetails(persistenceError, 'failure persistence');
        logger.error('Failed to record scheduled report processing failure.', {
          ...context, stage, errorReason: details.reason, errorType: details.errorType,
          persistenceErrorReason: persistenceDetails.reason, persistenceErrorType: persistenceDetails.errorType,
        });
        throw new Error('Failed to record scheduled report processing failure; see worker logs.');
      }
      logger.error('Scheduled report processing failed.', {
        ...context, failedBeforeSend: failed, durationSeconds: now - startedAt,
        stage, errorReason: details.reason, errorType: details.errorType,
      });
    }
  }
}

export default new ScheduledReportWorkerService();
