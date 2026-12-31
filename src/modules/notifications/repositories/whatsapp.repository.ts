import { QueryTypes, Transaction } from 'sequelize';
import { sequelize } from '../../../models';
import { logger } from '../../../config/database';
import { createConfiguredError } from '../../../shared/utils/error.util';
import type {
  WhatsAppConfiguration,
  WhatsAppTemplate,
  WhatsAppTransaction,
} from '../channels/whatsapp/whatsapp.types';
import { advanceWhatsAppStatus, type WhatsAppStatus } from '../channels/whatsapp/whatsapp-webhook.util';
import scheduledReportExecutionService, { type ScheduledReportSendFence } from '../../reporting/services/scheduled-report-execution.service';

type Params = Record<string, string | number | boolean | null>;
export type ConfigurationInput = Omit<WhatsAppConfiguration, 'id' | 'accessTokenEncrypted' | 'connectionStatus' | 'isEnabled' | 'tokenExpiresAt'> & {
  accessTokenEncrypted?: string;
  tokenExpiresAt?: number | null;
  isEnabled?: boolean;
};
export interface StoredWhatsAppEvent {
  eventKey: string;
  phoneNumberId: string;
  metaMessageId: string;
  eventType: 'sent' | 'delivered' | 'read' | 'failed';
  timestamp: number;
  errorCode: string | null;
  payload: Record<string, unknown>;
}

export class WhatsAppRepository {
  async userExists(hostId: number, userId: number): Promise<boolean> {
    const rows = await sequelize.query<{ id: number }>(
      'SELECT id FROM wd_users WHERE hostId=:hostId AND id=:userId AND isDeleted=0 LIMIT 1',
      { replacements: { hostId, userId }, type: QueryTypes.SELECT }
    );
    return rows.length > 0;
  }

  async configuration(hostId: number, transaction?: Transaction, lock = false): Promise<WhatsAppConfiguration | null> {
    const rows = await sequelize.query<WhatsAppConfiguration>(
      'SELECT id, hostId, businessAccountId, phoneNumberId, displayPhoneNumber, accessTokenEncrypted, ' +
      'tokenExpiresAt, apiVersion, connectionStatus, isEnabled FROM wd_whatsapp_configurations ' +
      `WHERE hostId = :hostId AND isDeleted = 0${lock ? ' FOR UPDATE' : ''}`,
      { replacements: { hostId }, type: QueryTypes.SELECT, transaction }
    );
    return rows[0] ?? null;
  }

  async saveConfiguration(values: ConfigurationInput): Promise<void> {
    await sequelize.transaction(async (transaction) => {
      const current = await this.configuration(values.hostId, transaction, true);
      if (!current && !values.accessTokenEncrypted) throw createConfiguredError('WHATSAPP_ERROR', 'WhatsApp access token is required.', 400, 'WHATSAPP_ERROR');
      const changed = !current || current.businessAccountId !== values.businessAccountId ||
        current.phoneNumberId !== values.phoneNumberId || current.apiVersion !== values.apiVersion ||
        values.accessTokenEncrypted !== undefined;
      if (values.isEnabled && (changed || current?.connectionStatus !== 'CONNECTED')) {
        throw createConfiguredError('WHATSAPP_ERROR', 'Test the current WhatsApp configuration before enabling it.', 409, 'WHATSAPP_ERROR');
      }
      const connectionStatus = changed ? 'NOT_TESTED' : current.connectionStatus;
      const isEnabled = changed ? false : (values.isEnabled ?? Boolean(current.isEnabled));
      const accessTokenEncrypted = values.accessTokenEncrypted ?? current.accessTokenEncrypted;
      const now = Math.floor(Date.now() / 1000);
      const tokenExpiresAt = values.tokenExpiresAt === undefined ? current?.tokenExpiresAt ?? null : values.tokenExpiresAt;
      const replacements = { ...values, accessTokenEncrypted, tokenExpiresAt, connectionStatus, isEnabled, now };
      if (current) {
        await sequelize.query(
          'UPDATE wd_whatsapp_configurations SET businessAccountId=:businessAccountId, phoneNumberId=:phoneNumberId, ' +
          'displayPhoneNumber=:displayPhoneNumber, accessTokenEncrypted=:accessTokenEncrypted, tokenExpiresAt=:tokenExpiresAt, ' +
          'apiVersion=:apiVersion, connectionStatus=:connectionStatus, isEnabled=:isEnabled, updatedAt=:now ' +
          'WHERE hostId=:hostId AND id=:id AND isDeleted=0',
          { replacements: { ...replacements, id: current.id }, transaction }
        );
        if (current.businessAccountId !== values.businessAccountId) {
          await sequelize.query(
            "UPDATE wd_whatsapp_templates SET isEnabled=0,metaStatus='UNKNOWN',updatedAt=:now WHERE hostId=:hostId AND configurationId=:id",
            { replacements: { hostId: values.hostId, id: current.id, now }, transaction }
          );
        }
      } else {
        await sequelize.query(
          'INSERT INTO wd_whatsapp_configurations ' +
          '(hostId,businessAccountId,phoneNumberId,displayPhoneNumber,accessTokenEncrypted,tokenExpiresAt,apiVersion,connectionStatus,isEnabled,createdAt,updatedAt) ' +
          'VALUES (:hostId,:businessAccountId,:phoneNumberId,:displayPhoneNumber,:accessTokenEncrypted,:tokenExpiresAt,:apiVersion,:connectionStatus,:isEnabled,:now,:now)',
          { replacements, transaction }
        );
      }
    });
  }

  async setConfigurationState(config: WhatsAppConfiguration, status: string, enabled: boolean): Promise<boolean> {
    return sequelize.transaction(async (transaction) => {
      const current = await this.configuration(Number(config.hostId), transaction, true);
      if (!current || Number(current.id) !== Number(config.id) || current.businessAccountId !== config.businessAccountId ||
          current.phoneNumberId !== config.phoneNumberId || current.apiVersion !== config.apiVersion ||
          current.accessTokenEncrypted !== config.accessTokenEncrypted || current.connectionStatus !== config.connectionStatus ||
          Boolean(current.isEnabled) !== Boolean(config.isEnabled)) return false;
      await sequelize.query(
        'UPDATE wd_whatsapp_configurations SET connectionStatus=:status,isEnabled=:enabled,updatedAt=:now ' +
        'WHERE hostId=:hostId AND id=:id AND isDeleted=0',
        { replacements: { hostId: config.hostId, id: config.id, status, enabled, now: Math.floor(Date.now() / 1000) }, transaction }
      );
      return true;
    });
  }

  async syncTemplates(hostId: number, configurationId: number, businessAccountId: string, templates: Omit<WhatsAppTemplate, 'id' | 'hostId' | 'configurationId' | 'isEnabled'>[]): Promise<void> {
    await sequelize.transaction(async (transaction) => {
      const rows = await sequelize.query<{ id: number }>(
        "SELECT id FROM wd_whatsapp_configurations WHERE hostId=:hostId AND id=:configurationId AND businessAccountId=:businessAccountId AND connectionStatus='CONNECTED' AND isDeleted=0 FOR UPDATE",
        { replacements: { hostId, configurationId, businessAccountId }, transaction, type: QueryTypes.SELECT }
      );
      if (!rows.length) throw new Error('WhatsApp configuration changed during template synchronization.');
      for (const template of templates) {
        await sequelize.query(
          'INSERT INTO wd_whatsapp_templates ' +
          '(hostId,configurationId,metaTemplateId,templateName,templateCategory,languageCode,headerType,bodyText,footerText,components,metaStatus,isEnabled,createdAt,updatedAt) ' +
          'VALUES (:hostId,:configurationId,:metaTemplateId,:templateName,:templateCategory,:languageCode,:headerType,:bodyText,:footerText,:components,:metaStatus,0,:now,:now) ' +
          'ON DUPLICATE KEY UPDATE metaTemplateId=VALUES(metaTemplateId),templateCategory=VALUES(templateCategory),' +
          'headerType=VALUES(headerType),bodyText=VALUES(bodyText),footerText=VALUES(footerText),components=VALUES(components),' +
          'metaStatus=VALUES(metaStatus),updatedAt=VALUES(updatedAt)',
          { replacements: { ...template, hostId, configurationId, components: JSON.stringify(template.components), now: Math.floor(Date.now() / 1000) }, transaction }
        );
      }
    });
  }

  async template(hostId: number, selector: { id?: number; name?: string; language?: string }): Promise<WhatsAppTemplate | null> {
    const where = selector.id !== undefined ? 'id=:id' : 'templateName=:name AND languageCode=:language';
    const rows = await sequelize.query<WhatsAppTemplate>(
      `SELECT * FROM wd_whatsapp_templates WHERE hostId=:hostId AND isDeleted=0 AND ${where} LIMIT 1`,
      { replacements: { hostId, ...selector }, type: QueryTypes.SELECT }
    );
    return rows[0] ?? null;
  }

  async listTemplates(hostId: number, filters: Params): Promise<WhatsAppTemplate[]> {
    const fields = ['templateName', 'metaStatus', 'isEnabled', 'languageCode', 'templateCategory'];
    const where = fields.filter((field) => filters[field] !== undefined);
    return sequelize.query<WhatsAppTemplate>(
      `SELECT * FROM wd_whatsapp_templates WHERE hostId=:hostId AND isDeleted=0${where.map((field) => ` AND ${field}=:${field}`).join('')} ORDER BY id DESC`,
      { replacements: { ...filters, hostId }, type: QueryTypes.SELECT }
    );
  }

  async setTemplateEnabled(hostId: number, id: number, enabled: boolean): Promise<void> {
    await sequelize.query(
      'UPDATE wd_whatsapp_templates SET isEnabled=:enabled,updatedAt=:now WHERE hostId=:hostId AND id=:id AND isDeleted=0',
      { replacements: { hostId, id, enabled, now: Math.floor(Date.now() / 1000) } }
    );
  }

  async createTransaction(
    input: Omit<WhatsAppTransaction, 'id' | 'metaMessageId' | 'errorCode' | 'errorMessage' | 'isRetryable' | 'sentAt' | 'deliveredAt' | 'readAt' | 'failedAt'>,
    retryOf?: number,
    scheduled?: ScheduledReportSendFence
  ): Promise<number> {
    return sequelize.transaction(async (transaction) => {
      if (scheduled) {
        if (input.hostId !== scheduled.hostId || input.senderHostId !== scheduled.senderHostId ||
            input.recipientPhone !== scheduled.recipientPhone || input.recipientUserId !== scheduled.recipientUserId ||
            input.purpose !== 'SCHEDULED_REPORT' || input.referenceType !== 'REPORT_EXECUTION' ||
            input.referenceId !== String(scheduled.executionId)) {
          throw new Error('WhatsApp transaction does not match the scheduled report claim.');
        }
        const previousId = await scheduledReportExecutionService.lockForSend(scheduled, transaction);
        if ((previousId ?? undefined) !== retryOf) throw new Error('Scheduled report retry does not match its previous transaction.');
      }
      if (retryOf !== undefined) {
        const previous = await sequelize.query<{ status: string; isRetryable: number }>(
          'SELECT status,isRetryable FROM wd_whatsapp_transactions WHERE hostId=:hostId AND id=:retryOf AND isDeleted=0 FOR UPDATE',
          { replacements: { hostId: input.hostId, retryOf }, type: QueryTypes.SELECT, transaction }
        );
        if (!previous.length || previous[0].status !== 'FAILED' || !previous[0].isRetryable) {
          throw createConfiguredError('WHATSAPP_ERROR', 'This message is no longer eligible for retry.', 409, 'WHATSAPP_ERROR');
        }
      }
      const [id] = await sequelize.query(
        'INSERT INTO wd_whatsapp_transactions ' +
        '(hostId,senderHostId,configurationId,phoneNumberId,templateId,recipientPhone,recipientUserId,recipientType,messageType,purpose,referenceType,referenceId,messageBody,status,createdAt,updatedAt) ' +
        'VALUES (:hostId,:senderHostId,:configurationId,:phoneNumberId,:templateId,:recipientPhone,:recipientUserId,:recipientType,:messageType,:purpose,:referenceType,:referenceId,:messageBody,:status,:createdAt,:createdAt)',
        { replacements: { ...input, senderHostId: input.senderHostId ?? input.hostId, messageBody: JSON.stringify(input.messageBody) }, type: QueryTypes.INSERT, transaction }
      );
      if (scheduled) await scheduledReportExecutionService.linkSending(scheduled, Number(id), transaction);
      return Number(id);
    });
  }

  async transaction(hostId: number, id: number): Promise<WhatsAppTransaction | null> {
    const rows = await sequelize.query<WhatsAppTransaction>(
      'SELECT * FROM wd_whatsapp_transactions WHERE hostId=:hostId AND id=:id AND isDeleted=0',
      { replacements: { hostId, id }, type: QueryTypes.SELECT }
    );
    return rows[0] ?? null;
  }

  async updateTransaction(hostId: number, id: number, values: Params): Promise<void> {
    const allowed = ['status', 'metaMessageId', 'errorCode', 'errorMessage', 'isRetryable', 'sentAt', 'failedAt'];
    const fields = Object.keys(values);
    if (!fields.length || fields.some((field) => !allowed.includes(field))) throw new Error('Invalid WhatsApp transaction update.');
    await sequelize.transaction(async (transaction) => {
      const rows = await sequelize.query<{ purpose: string; referenceType: string | null }>(
        'SELECT purpose,referenceType FROM wd_whatsapp_transactions WHERE hostId=:hostId AND id=:id AND isDeleted=0 FOR UPDATE',
        { replacements: { hostId, id }, type: QueryTypes.SELECT, transaction }
      );
      if (!rows.length) throw new Error('WhatsApp transaction not found.');
      await sequelize.query(
        `UPDATE wd_whatsapp_transactions SET ${fields.map((field) => `${field}=:${field}`).join(',')},updatedAt=:now ` +
        'WHERE hostId=:hostId AND id=:id AND isDeleted=0',
        { replacements: { ...values, hostId, id, now: Math.floor(Date.now() / 1000) }, transaction }
      );
      if (rows[0].purpose === 'SCHEDULED_REPORT' && rows[0].referenceType === 'REPORT_EXECUTION') {
        await this.syncScheduledReportDelivery(hostId, id, transaction);
      }
    });
  }

  private async syncScheduledReportDelivery(hostId: number, id: number, transaction: Transaction): Promise<void> {
    const rows = await sequelize.query<{
      referenceId: string | null;
      status: WhatsAppStatus;
      sentAt: number | null;
      deliveredAt: number | null;
      readAt: number | null;
      failedAt: number | null;
      isRetryable: number | boolean;
      errorMessage: string | null;
    }>(
      'SELECT referenceId,status,sentAt,deliveredAt,readAt,failedAt,isRetryable,errorMessage FROM wd_whatsapp_transactions ' +
      'WHERE hostId=:hostId AND id=:id AND isDeleted=0',
      { replacements: { hostId, id }, type: QueryTypes.SELECT, transaction }
    );
    if (!rows.length) throw new Error('WhatsApp transaction not found during report synchronization.');
    const message = rows[0];
    if (message.status !== 'SENT' && message.status !== 'DELIVERED' && message.status !== 'READ' && message.status !== 'FAILED') return;
    const executionId = Number(message.referenceId);
    if (!Number.isSafeInteger(executionId) || executionId < 1) {
      logger.warn('WhatsApp scheduled report transaction has an invalid reference.', { hostId, transactionId: id });
      return;
    }
    const matched = await scheduledReportExecutionService.syncDelivery({
      hostId, executionId, transactionId: id, status: message.status,
      sentAt: message.sentAt, deliveredAt: message.deliveredAt, readAt: message.readAt, failedAt: message.failedAt,
      isRetryable: Number(message.isRetryable) === 1,
      errorMessage: message.status === 'FAILED' ? message.errorMessage : null,
    }, transaction);
    if (!matched) logger.warn('WhatsApp scheduled report transaction has no matching execution.', { hostId, transactionId: id, executionId });
  }

  async listTransactions(hostId: number, filters: Params, page: number, limit: number, sort: 'ASC' | 'DESC') {
    const fields = ['recipientPhone', 'recipientUserId', 'templateId', 'status', 'purpose', 'referenceType', 'referenceId'];
    const conditions = fields.filter((field) => filters[field] !== undefined).map((field) => `${field}=:${field}`);
    if (filters.startDate !== undefined) conditions.push('createdAt>=:startDate');
    if (filters.endDate !== undefined) conditions.push('createdAt<=:endDate');
    const where = `hostId=:hostId AND isDeleted=0${conditions.map((condition) => ` AND ${condition}`).join('')}`;
    const replacements = { ...filters, hostId, limit, offset: (page - 1) * limit };
    const rows = await sequelize.query<WhatsAppTransaction>(
      `SELECT * FROM wd_whatsapp_transactions WHERE ${where} ORDER BY id ${sort} LIMIT :limit OFFSET :offset`,
      { replacements, type: QueryTypes.SELECT }
    );
    const counts = await sequelize.query<{ total: number }>(
      `SELECT COUNT(*) AS total FROM wd_whatsapp_transactions WHERE ${where}`,
      { replacements, type: QueryTypes.SELECT }
    );
    const total = Number(counts[0].total);
    return { transactions: rows, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
  }

  async persistWebhookEvents(events: StoredWhatsAppEvent[]): Promise<void> {
    await sequelize.transaction(async (transaction) => {
      for (const event of events) {
        await sequelize.query(
          'INSERT INTO wd_whatsapp_webhook_events ' +
          '(hostId,phoneNumberId,metaMessageId,eventType,eventKey,payload,createdAt,updatedAt) ' +
          'VALUES (NULL,:phoneNumberId,:metaMessageId,:eventType,:eventKey,:payload,:now,:now) ' +
          'ON DUPLICATE KEY UPDATE eventKey=eventKey',
          { replacements: { ...event, payload: JSON.stringify(event), now: Math.floor(Date.now() / 1000) }, transaction }
        );
      }
    });
  }

  async readyWebhookEventIds(limit: number): Promise<number[]> {
    const rows = await sequelize.query<{ id: number }>(
      'SELECT e.id FROM wd_whatsapp_webhook_events e ' +
      'INNER JOIN wd_whatsapp_transactions t ON t.phoneNumberId=e.phoneNumberId AND t.metaMessageId=e.metaMessageId AND t.isDeleted=0 ' +
      'WHERE e.processedAt IS NULL AND e.isDeleted=0 ORDER BY e.id ASC LIMIT :limit',
      { replacements: { limit }, type: QueryTypes.SELECT }
    );
    return rows.map((row) => Number(row.id));
  }

  async applyWebhookEvent(eventId: number): Promise<void> {
    await sequelize.transaction(async (transaction) => {
      const events = await sequelize.query<{ id: number; phoneNumberId: string; metaMessageId: string; payload: string | StoredWhatsAppEvent }>(
        'SELECT id,phoneNumberId,metaMessageId,payload FROM wd_whatsapp_webhook_events ' +
        'WHERE id=:eventId AND processedAt IS NULL AND isDeleted=0 FOR UPDATE',
        { replacements: { eventId }, type: QueryTypes.SELECT, transaction }
      );
      if (!events.length) return;
      const event = events[0];
      const payload: StoredWhatsAppEvent = typeof event.payload === 'string' ? JSON.parse(event.payload) : event.payload;
      const rows = await sequelize.query<{ id: number; hostId: number; status: WhatsAppStatus; statusEventAt: number | null; purpose: string; referenceType: string | null }>(
        'SELECT id,hostId,status,statusEventAt,purpose,referenceType FROM wd_whatsapp_transactions ' +
        'WHERE phoneNumberId=:phoneNumberId AND metaMessageId=:metaMessageId AND isDeleted=0 FOR UPDATE',
        { replacements: { phoneNumberId: event.phoneNumberId, metaMessageId: event.metaMessageId }, type: QueryTypes.SELECT, transaction }
      );
      if (!rows.length) return;
      const message = rows[0];
      const incoming = payload.eventType.toUpperCase() as WhatsAppStatus;
      const stale = message.statusEventAt !== null && payload.timestamp < Number(message.statusEventAt);
      const next = stale && incoming === 'FAILED' ? message.status : advanceWhatsAppStatus(message.status, incoming);
      const column = { sent: 'sentAt', delivered: 'deliveredAt', read: 'readAt', failed: 'failedAt' }[payload.eventType];
      await sequelize.query(
        `UPDATE wd_whatsapp_transactions SET status=:status,${column}=COALESCE(${column},:timestamp),` +
        'statusEventAt=CASE WHEN statusEventAt IS NULL OR statusEventAt < :timestamp THEN :timestamp ELSE statusEventAt END,' +
        'errorCode=CASE WHEN :applyFailure = 1 THEN :errorCode ELSE errorCode END,' +
        "errorMessage=CASE WHEN :applyFailure = 1 THEN 'Meta reported a failed message.' ELSE errorMessage END," +
        'isRetryable=CASE WHEN :applyFailure = 1 THEN 1 ELSE isRetryable END,updatedAt=:now WHERE id=:id AND hostId=:hostId',
        { replacements: {
          status: next, timestamp: payload.timestamp, applyFailure: !stale && payload.eventType === 'failed' && next === 'FAILED',
          errorCode: payload.errorCode, now: Math.floor(Date.now() / 1000), id: message.id, hostId: message.hostId,
        }, transaction }
      );
      if (message.purpose === 'SCHEDULED_REPORT' && message.referenceType === 'REPORT_EXECUTION') {
        await this.syncScheduledReportDelivery(Number(message.hostId), Number(message.id), transaction);
      }
      await sequelize.query(
        'UPDATE wd_whatsapp_webhook_events SET hostId=:hostId,processedAt=:now,updatedAt=:now WHERE id=:eventId',
        { replacements: { hostId: message.hostId, now: Math.floor(Date.now() / 1000), eventId }, transaction }
      );
    });
  }
}

export default new WhatsAppRepository();
