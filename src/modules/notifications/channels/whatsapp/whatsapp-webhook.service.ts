import { createHash } from 'node:crypto';
import { logger } from '../../../../config/database';
import repository, { StoredWhatsAppEvent, WhatsAppRepository } from '../../repositories/whatsapp.repository';

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function redactCredentials(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactCredentials);
  if (!isRecord(value)) return value;
  return redactRecord(value);
}

function redactRecord(value: JsonRecord): JsonRecord {
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [
    key,
    /token|secret|authorization|password/i.test(key) ? '[redacted]' : redactCredentials(child),
  ]));
}

export class WhatsAppWebhookService {
  constructor(private readonly repo: WhatsAppRepository = repository) {}

  async accept(value: unknown): Promise<number> {
    if (!isRecord(value) || value.object !== 'whatsapp_business_account' || !Array.isArray(value.entry)) {
      throw new Error('Invalid WhatsApp webhook payload.');
    }
    const events: StoredWhatsAppEvent[] = [];
    for (const entry of value.entry) {
      if (!isRecord(entry) || !Array.isArray(entry.changes)) continue;
      for (const change of entry.changes) {
        if (!isRecord(change) || !isRecord(change.value) || !isRecord(change.value.metadata) || !Array.isArray(change.value.statuses)) continue;
        const phoneNumberId = change.value.metadata.phone_number_id;
        if (typeof phoneNumberId !== 'string' || !/^\d{1,32}$/.test(phoneNumberId)) continue;
        for (const status of change.value.statuses) {
          if (!isRecord(status)) continue;
          const type = status.status;
          const timestamp = Number(status.timestamp);
          if ((type !== 'sent' && type !== 'delivered' && type !== 'read' && type !== 'failed') ||
              typeof status.id !== 'string' || !status.id || status.id.length > 255 ||
              !Number.isSafeInteger(timestamp) || timestamp <= 0) continue;
          const firstError = Array.isArray(status.errors) && isRecord(status.errors[0]) ? status.errors[0] : null;
          const errorCode = firstError && Number.isSafeInteger(firstError.code) ? String(firstError.code) : null;
          const eventKey = createHash('sha256').update(JSON.stringify([phoneNumberId, status])).digest('hex');
          events.push({
            eventKey, phoneNumberId, metaMessageId: status.id, eventType: type,
            timestamp, errorCode, payload: redactRecord(status),
          });
        }
      }
    }
    await this.repo.persistWebhookEvents(events);
    return events.length;
  }

  async processPending(limit = 100): Promise<number> {
    const ids = await this.repo.readyWebhookEventIds(limit);
    let failures = 0;
    for (const id of ids) {
      try {
        await this.repo.applyWebhookEvent(id);
      } catch (error) {
        failures += 1;
        logger.error('WhatsApp webhook event processing failed.', {
          eventId: id, errorType: error instanceof Error ? error.name : 'UnknownError',
        });
      }
    }
    if (failures) throw new Error(`${failures} WhatsApp webhook events failed processing.`);
    return ids.length;
  }
}

export default new WhatsAppWebhookService();
