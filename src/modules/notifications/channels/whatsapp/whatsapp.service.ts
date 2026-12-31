import { parsePhoneNumberFromString } from 'libphonenumber-js/max';
import { UniqueConstraintError } from 'sequelize';
import { logger } from '../../../../config/database';
import { createConfiguredError } from '../../../../shared/utils/error.util';
import repository, { WhatsAppRepository } from '../../repositories/whatsapp.repository';
import { decryptWhatsAppToken, encryptWhatsAppToken } from './whatsapp-credential.util';
import { WhatsAppMetaClient, WhatsAppMetaError } from './whatsapp-meta.client';
import type { WhatsAppConfiguration, WhatsAppTemplate, WhatsAppTransaction } from './whatsapp.types';

type Body = Record<string, unknown>;

export interface ScheduledWhatsAppRequest {
  hostId: number;
  senderHostId: number;
  executionId: number;
  workerId: string;
  leaseSeconds: number;
  recipientPhone: string;
  recipientUserId: number | null;
  templateName: string;
  languageCode: string;
  parameters: string[] | Record<string, string>;
  previousTransactionId: number | null;
}

function fail(message: string, status = 400): never {
  throw createConfiguredError('WHATSAPP_ERROR', message, status, 'WHATSAPP_ERROR');
}

function text(value: unknown, name: string, max: number, optional = false): string {
  if ((value === undefined || value === null || value === '') && optional) return '';
  if (typeof value !== 'string' || value.trim() === '' || value.length > max) fail(`Invalid ${name}.`);
  return value.trim();
}

function id(value: unknown, name: string): number {
  if ((typeof value !== 'number' && typeof value !== 'string') ||
      (typeof value === 'string' && !/^\d+$/.test(value))) fail(`Invalid ${name}.`);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) fail(`Invalid ${name}.`);
  return parsed;
}

function referenceId(value: unknown): string {
  if (typeof value !== 'string' && (typeof value !== 'number' || !Number.isSafeInteger(value))) {
    fail('Invalid reference ID.');
  }
  return text(String(value), 'reference ID', 128);
}

function record(value: unknown): Body {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('Expected an object.');
  return value as Body;
}

function json(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return fail('Invalid stored WhatsApp JSON.', 500); }
}

function credentials(config: WhatsAppConfiguration) {
  return { apiVersion: config.apiVersion, accessToken: decryptWhatsAppToken(Number(config.hostId), config.accessTokenEncrypted) };
}

function safeConfiguration(config: WhatsAppConfiguration) {
  const { accessTokenEncrypted: _credential, ...safe } = config;
  return safe;
}

function normalizeTemplate(value: Body): Omit<WhatsAppTemplate, 'id' | 'hostId' | 'configurationId' | 'isEnabled'> {
  if (!Array.isArray(value.components)) fail('Meta returned invalid template components.', 502);
  const components = value.components.map(record);
  const header = components.find((component) => component.type === 'HEADER');
  const body = components.find((component) => component.type === 'BODY');
  const footer = components.find((component) => component.type === 'FOOTER');
  return {
    metaTemplateId: text(value.id, 'Meta template ID', 64),
    templateName: text(value.name, 'template name', 128),
    templateCategory: text(value.category, 'category', 32, true) || null,
    languageCode: text(value.language, 'language code', 32),
    headerType: header ? text(header.format, 'header format', 32, true) || null : null,
    bodyText: body ? text(body.text, 'body text', 65535, true) || null : null,
    footerText: footer ? text(footer.text, 'footer text', 65535, true) || null : null,
    components,
    metaStatus: text(value.status, 'Meta status', 32),
  };
}

function buildMessage(template: WhatsAppTemplate, phone: string, parameters: unknown): Body {
  const components = json(template.components);
  if (!Array.isArray(components)) fail('Stored template components are invalid.', 409);
  for (const component of components.map(record)) {
    if (component.type === 'HEADER' && (component.format !== 'TEXT' || /\{\{[^}]+\}\}/.test(String(component.text ?? '')))) {
      fail('This template requires an unsupported header parameter.', 409);
    }
    if (component.type === 'BUTTONS' && JSON.stringify(component).includes('{{')) {
      fail('This template requires unsupported button parameters.', 409);
    }
  }
  const bodyText = template.bodyText ?? '';
  const placeholders = [...bodyText.matchAll(/\{\{([^{}]+)\}\}/g)].map((match) => match[1]);
  const numbered = placeholders.every((value) => /^\d+$/.test(value));
  const named = placeholders.length > 0 && placeholders.every((value) => /^[a-z_]+$/.test(value));
  if ((!numbered && !named) || bodyText.replace(/\{\{[^{}]+\}\}/g, '').includes('{{')) {
    fail('Unsupported or mixed template BODY parameters.', 409);
  }
  let metaParameters: Body[];
  if (named) {
    if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)) {
      fail('Named parameters must be an object of text values.');
    }
    const values = record(parameters);
    const names = [...new Set(placeholders)];
    if (Object.keys(values).length !== names.length ||
        names.some((name) => {
          const value = values[name];
          return !Object.prototype.hasOwnProperty.call(values, name) ||
            typeof value !== 'string' || value.length > 1024;
        })) {
      fail('Body parameters do not match the template.', 400);
    }
    metaParameters = names.map((name) => ({ type: 'text', parameter_name: name, text: values[name] }));
  } else {
    if (!Array.isArray(parameters) || parameters.some((value) => typeof value !== 'string' || value.length > 1024)) {
      fail('Parameters must be an array of text values.');
    }
    const indices = placeholders.map(Number);
    const expected = indices.length ? Math.max(...indices) : 0;
    if (expected !== parameters.length || indices.some((value) => value < 1 || value > expected) ||
        Array.from({ length: expected }, (_, index) => index + 1).some((value) => !indices.includes(value))) {
      fail('Body parameters do not match the template.', 400);
    }
    metaParameters = parameters.map((value) => ({ type: 'text', text: value }));
  }
  return {
    messaging_product: 'whatsapp',
    to: phone.replace(/^\+/, ''),
    type: 'template',
    template: {
      name: template.templateName,
      language: { code: template.languageCode },
      ...(metaParameters.length ? { components: [{ type: 'body', parameters: metaParameters }] } : {}),
    },
  };
}

export class WhatsAppService {
  constructor(private readonly repo: WhatsAppRepository = repository, private readonly meta = new WhatsAppMetaClient()) {}

  async configuration(hostId: number) {
    const config = await this.repo.configuration(id(hostId, 'host ID'));
    if (!config) fail('WhatsApp configuration not found.', 404);
    return safeConfiguration(config);
  }

  async saveConfiguration(hostId: number, input: Body) {
    hostId = id(hostId, 'host ID');
    const account = text(input.businessAccountId, 'business account ID', 32);
    const phone = text(input.phoneNumberId, 'phone number ID', 32);
    const version = text(input.apiVersion ?? process.env.META_GRAPH_API_VERSION, 'API version', 20);
    if (!/^\d+$/.test(account) || !/^\d+$/.test(phone) || !/^v\d+\.\d+$/.test(version)) fail('Invalid Meta identifiers or API version.');
    const token = text(input.accessToken, 'access token', 4096, true);
    const expiry = input.tokenExpiresAt === undefined ? undefined : input.tokenExpiresAt === null ? null : id(input.tokenExpiresAt, 'token expiry');
    if (input.isEnabled !== undefined && typeof input.isEnabled !== 'boolean') fail('isEnabled must be a boolean.');
    try {
      await this.repo.saveConfiguration({
        hostId, businessAccountId: account, phoneNumberId: phone,
        displayPhoneNumber: text(input.displayPhoneNumber, 'display phone number', 32),
        accessTokenEncrypted: token ? encryptWhatsAppToken(hostId, token) : undefined,
        tokenExpiresAt: expiry, apiVersion: version,
        isEnabled: input.isEnabled as boolean | undefined,
      });
    } catch (error) {
      if (error instanceof UniqueConstraintError) fail('That WhatsApp phone number is already connected to a host.', 409);
      if (error instanceof Error && 'code' in error && error.code === 'WHATSAPP_ERROR') throw error;
      logger.error('Failed to save WhatsApp configuration.', { hostId, errorType: error instanceof Error ? error.name : 'UnknownError' });
      fail('WhatsApp configuration could not be saved.', 503);
    }
    return this.configuration(hostId);
  }

  async testConfiguration(hostId: number) {
    const config = await this.requireConfiguration(hostId);
    const api = credentials(config);
    let account: Record<string, unknown>;
    let phones: Record<string, unknown>[];
    try {
      [account, phones] = await Promise.all([
        this.meta.getObject(api, config.businessAccountId, ['id']),
        this.meta.getPhoneNumbers(api, config.businessAccountId),
      ]);
    } catch (error) {
      if (error instanceof WhatsAppMetaError && [400, 401, 403].includes(error.httpStatus ?? 0)) {
        if (!await this.repo.setConfigurationState(config, 'ERROR', false)) fail('Configuration changed; please retry.', 409);
      }
      throw error;
    }
    if (account.id !== config.businessAccountId || !phones.some((phone) => phone.id === config.phoneNumberId)) {
      if (!await this.repo.setConfigurationState(config, 'ERROR', false)) fail('Configuration changed; please retry.', 409);
      fail('The configured phone number does not belong to the WhatsApp Business account.', 400);
    }
    if (!await this.repo.setConfigurationState(config, 'CONNECTED', Boolean(config.isEnabled))) {
      fail('WhatsApp configuration changed during the test; please retry.', 409);
    }
    return { connected: true };
  }

  async disconnect(hostId: number) {
    const config = await this.requireConfiguration(hostId);
    if (!await this.repo.setConfigurationState(config, 'DISCONNECTED', false)) fail('Configuration changed; please retry.', 409);
    return { disconnected: true };
  }

  async syncTemplates(hostId: number) {
    const config = await this.requireConnected(hostId, false);
    const templates = (await this.meta.getTemplates(credentials(config), config.businessAccountId)).map(normalizeTemplate);
    await this.repo.syncTemplates(hostId, Number(config.id), config.businessAccountId, templates);
    return { synchronized: templates.length };
  }

  async listTemplates(hostId: number, input: Body) {
    const filters: Record<string, string | boolean> = {};
    for (const key of ['templateName', 'metaStatus', 'languageCode', 'templateCategory']) {
      if (input[key] !== undefined && input[key] !== '') filters[key] = text(input[key], key, 128);
    }
    if (input.isEnabled !== undefined) {
      if (typeof input.isEnabled !== 'boolean') fail('isEnabled must be a boolean.');
      filters.isEnabled = input.isEnabled;
    }
    return this.repo.listTemplates(id(hostId, 'host ID'), filters);
  }

  async getTemplate(hostId: number, templateId: unknown) {
    const template = await this.repo.template(id(hostId, 'host ID'), { id: id(templateId, 'template ID') });
    if (!template) fail('WhatsApp template not found.', 404);
    return template;
  }

  async updateTemplate(hostId: number, input: Body) {
    const template = await this.getTemplate(hostId, input.templateId);
    if (typeof input.isEnabled !== 'boolean') fail('isEnabled must be a boolean.');
    await this.repo.setTemplateEnabled(hostId, Number(template.id), input.isEnabled);
    return this.getTemplate(hostId, template.id);
  }

  async sendTemplateMessage(hostId: number, input: Body, retryOf?: number) {
    return this.submitTemplateMessage(hostId, input, retryOf);
  }

  async sendScheduledReport(request: ScheduledWhatsAppRequest) {
    const hostId = id(request.hostId, 'host ID');
    const senderHostId = id(request.senderHostId, 'sender host ID');
    const executionId = id(request.executionId, 'execution ID');
    const workerId = text(request.workerId, 'worker ID', 128);
    const leaseSeconds = id(request.leaseSeconds, 'lease duration');
    const retryOf = request.previousTransactionId === null ? undefined : id(request.previousTransactionId, 'previous transaction ID');
    return this.submitTemplateMessage(hostId, {
      recipientPhone: request.recipientPhone, recipientUserId: request.recipientUserId,
      templateName: request.templateName, languageCode: request.languageCode, parameters: request.parameters,
      purpose: 'SCHEDULED_REPORT', referenceType: 'REPORT_EXECUTION', referenceId: executionId,
    }, retryOf, { senderHostId, executionId, workerId, leaseSeconds });
  }

  private async submitTemplateMessage(
    hostId: number,
    input: Body,
    retryOf?: number,
    scheduled?: { senderHostId: number; executionId: number; workerId: string; leaseSeconds: number }
  ) {
    if (process.env.WHATSAPP_ENABLED !== 'true') fail('WhatsApp integration is not enabled.', 503);
    const phoneInput = text(input.recipientPhone, 'recipient phone', 32);
    if (!/^\+[1-9]\d{6,14}$/.test(phoneInput)) fail('Recipient phone must use international E.164 format.');
    const phone = parsePhoneNumberFromString(phoneInput);
    if (!phone?.isValid()) fail('Invalid recipient phone.');
    const senderHostId = scheduled?.senderHostId ?? hostId;
    const config = await this.requireConnected(senderHostId, true);
    const templateName = text(input.templateName, 'template name', 128);
    const languageCode = text(input.languageCode, 'language code', 32);
    const template = await this.repo.template(senderHostId, { name: templateName, language: languageCode });
    if (!template || template.metaStatus !== 'APPROVED' || !template.isEnabled || Number(template.configurationId) !== Number(config.id)) {
      fail('An enabled, approved WhatsApp template is required.', 409);
    }
    const body = buildMessage(template, phone.number, input.parameters ?? []);
    const recipientUserId = input.recipientUserId == null ? null : id(input.recipientUserId, 'recipient user ID');
    if (recipientUserId !== null && !await this.repo.userExists(hostId, recipientUserId)) fail('Recipient user not found.', 404);
    const purpose = text(input.purpose, 'purpose', 128);
    const referenceType = text(input.referenceType, 'reference type', 64, true) || null;
    if (!scheduled && purpose === 'SCHEDULED_REPORT' && referenceType === 'REPORT_EXECUTION') {
      fail('Scheduled report messages can only be sent by the report worker.', 409);
    }
    const api = credentials(config);
    const now = Math.floor(Date.now() / 1000);
    const transactionId = await this.repo.createTransaction({
      hostId, senderHostId, configurationId: Number(config.id), phoneNumberId: config.phoneNumberId, templateId: Number(template.id),
      recipientPhone: phone.number, recipientUserId,
      recipientType: text(input.recipientType, 'recipient type', 32, true) || null,
      messageType: 'TEMPLATE', purpose,
      referenceType,
      referenceId: input.referenceId == null ? null : referenceId(input.referenceId),
      messageBody: body, status: 'PENDING', createdAt: now,
    }, retryOf, scheduled ? {
      hostId, senderHostId, executionId: scheduled.executionId, workerId: scheduled.workerId,
      leaseSeconds: scheduled.leaseSeconds, now, recipientPhone: phone.number, recipientUserId,
      templateName, languageCode,
    } : undefined);
    await this.repo.updateTransaction(hostId, transactionId, { status: 'PROCESSING' });
    let metaMessageId: string;
    try {
      metaMessageId = await this.meta.sendMessage(api, config.phoneNumberId, body);
    } catch (error) {
      const definite = error instanceof WhatsAppMetaError && error.outcome === 'definite';
      try {
        await this.repo.updateTransaction(hostId, transactionId, {
          status: definite ? 'FAILED' : 'PROCESSING',
          errorCode: error instanceof WhatsAppMetaError && error.metaCode !== undefined ? String(error.metaCode) : (definite ? 'META_ERROR' : 'OUTCOME_UNKNOWN'),
          errorMessage: definite ? 'Meta rejected the message.' : 'Message outcome is unknown; do not retry automatically.',
          isRetryable: definite,
          ...(definite ? { failedAt: Math.floor(Date.now() / 1000) } : {}),
        });
      } catch (persistenceError) {
        logger.error('Failed to persist WhatsApp message failure.', {
          hostId, transactionId, errorType: persistenceError instanceof Error ? persistenceError.name : 'UnknownError',
        });
        return { transactionId, status: 'PROCESSING', outcome: 'unknown' };
      }
      return { transactionId, status: definite ? 'FAILED' : 'PROCESSING', outcome: definite ? 'definite' : 'unknown' };
    }
    try {
      await this.repo.updateTransaction(hostId, transactionId, {
        status: 'SENT', metaMessageId, sentAt: Math.floor(Date.now() / 1000),
      });
    } catch (error) {
      logger.error('Meta accepted a WhatsApp message but persistence failed.', {
        hostId, transactionId, metaMessageId, errorType: error instanceof Error ? error.name : 'UnknownError',
      });
      return { transactionId, status: 'PROCESSING', outcome: 'unknown' };
    }
    return { transactionId, status: 'SENT', metaMessageId };
  }

  async getMessage(hostId: number, transactionId: unknown) {
    const transaction = await this.repo.transaction(id(hostId, 'host ID'), id(transactionId, 'transaction ID'));
    if (!transaction) fail('WhatsApp message not found.', 404);
    return transaction;
  }

  async retryMessage(hostId: number, transactionId: unknown) {
    const previous = await this.getMessage(hostId, transactionId);
    if (previous.purpose === 'SCHEDULED_REPORT' && previous.referenceType === 'REPORT_EXECUTION') {
      fail('Scheduled report messages can only be retried through report executions.', 409);
    }
    if (previous.status !== 'FAILED' || !previous.isRetryable || !previous.templateId) fail('This message is not eligible for retry.', 409);
    const template = await this.getTemplate(hostId, previous.templateId);
    const body = record(json(previous.messageBody));
    const templateBody = record(body.template);
    const components = Array.isArray(templateBody.components) ? templateBody.components.map(record) : [];
    const component = components.find((item) => item.type === 'body');
    if (component && !Array.isArray(component.parameters)) fail('Stored WhatsApp parameters are invalid.', 409);
    const savedParameters = component && Array.isArray(component.parameters)
      ? component.parameters.map(record) : [];
    const hasNames = savedParameters.some((item) => item.parameter_name !== undefined);
    let parameters: unknown;
    if (hasNames) {
      const entries = savedParameters.map((item) => {
        if (typeof item.parameter_name !== 'string') fail('Stored WhatsApp parameters are invalid.', 409);
        return [item.parameter_name, item.text] as const;
      });
      if (new Set(entries.map(([name]) => name)).size !== entries.length) {
        fail('Stored WhatsApp parameters are invalid.', 409);
      }
      parameters = Object.fromEntries(entries);
    } else {
      parameters = savedParameters.map((item) => item.text);
    }
    return this.sendTemplateMessage(hostId, {
      recipientPhone: previous.recipientPhone, recipientUserId: previous.recipientUserId,
      recipientType: previous.recipientType, purpose: previous.purpose,
      referenceType: previous.referenceType, referenceId: previous.referenceId,
      templateName: template.templateName, languageCode: template.languageCode, parameters,
    }, Number(previous.id));
  }

  async listMessages(hostId: number, input: Body) {
    const page = input.page === undefined ? 1 : id(input.page, 'page');
    const limit = input.limit === undefined ? 20 : id(input.limit, 'limit');
    if (limit > 100) fail('Limit cannot exceed 100.');
    if (!Number.isSafeInteger((page - 1) * limit)) fail('Page is too large.');
    const sort = input.sort === undefined ? 'DESC' : text(input.sort, 'sort', 4).toUpperCase();
    if (sort !== 'ASC' && sort !== 'DESC') fail('Sort must be ASC or DESC.');
    const filters: Record<string, string | number> = {};
    for (const key of ['recipientPhone', 'status', 'purpose', 'referenceType', 'referenceId']) {
      if (input[key] !== undefined && input[key] !== null && input[key] !== '') {
        filters[key] = key === 'referenceId' ? referenceId(input[key]) : text(input[key], key, 128);
      }
    }
    for (const key of ['recipientUserId', 'templateId', 'startDate', 'endDate']) {
      if (input[key] !== undefined && input[key] !== null && input[key] !== '') filters[key] = id(input[key], key);
    }
    if (typeof filters.startDate === 'number' && typeof filters.endDate === 'number' && filters.startDate > filters.endDate) {
      fail('startDate must not be after endDate.');
    }
    if (typeof filters.status === 'string' && !['PENDING', 'PROCESSING', 'SENT', 'DELIVERED', 'READ', 'FAILED'].includes(filters.status)) {
      fail('Invalid message status.');
    }
    return this.repo.listTransactions(id(hostId, 'host ID'), filters, page, limit, sort);
  }

  private async requireConfiguration(hostId: number): Promise<WhatsAppConfiguration> {
    const config = await this.repo.configuration(id(hostId, 'host ID'));
    if (!config) fail('WhatsApp configuration not found.', 404);
    return config;
  }

  private async requireConnected(hostId: number, enabled: boolean): Promise<WhatsAppConfiguration> {
    const config = await this.requireConfiguration(hostId);
    if (config.connectionStatus !== 'CONNECTED' || (enabled && !config.isEnabled)) fail('WhatsApp configuration is not connected and enabled.', 409);
    if (config.tokenExpiresAt && Number(config.tokenExpiresAt) <= Math.floor(Date.now() / 1000)) fail('WhatsApp access token has expired.', 409);
    return config;
  }
}

export default new WhatsAppService();
