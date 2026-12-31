require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes, randomUUID, createHmac } = require('node:crypto');
const Sequelize = require('sequelize');
const migration = require('../../src/migrations/20261231160000-create-whatsapp-tables');
const senderMigration = require('../../src/migrations/20270101092000-add-whatsapp-sender-host');

test('isolated MySQL: configuration, templates, messages and webhook events remain tenant scoped', {
  skip: !process.env.WHATSAPP_TEST_MYSQL_SOCKET ? 'Requires an isolated MySQL socket' : false,
}, async () => {
  const options = {
    dialect: 'mysql',
    dialectOptions: { socketPath: process.env.WHATSAPP_TEST_MYSQL_SOCKET },
    logging: false,
  };
  const connection = new Sequelize.Sequelize('', 'root', '', options);
  const database = `whatsapp_test_${randomUUID().replaceAll('-', '')}`;
  let db;
  try {
    await connection.query(`CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4`);
    db = new Sequelize.Sequelize(database, 'root', '', options);
    await db.query('CREATE TABLE wd_hosts (id BIGINT PRIMARY KEY) ENGINE=InnoDB');
    await db.query('CREATE TABLE wd_users (id BIGINT PRIMARY KEY, hostId BIGINT NOT NULL, isDeleted TINYINT NOT NULL DEFAULT 0) ENGINE=InnoDB');
    await db.query('INSERT INTO wd_hosts (id) VALUES (7), (8)');
    await db.query('INSERT INTO wd_users (id,hostId) VALUES (10,7), (11,8)');
    await migration.up(db.getQueryInterface());
    await migration.up(db.getQueryInterface());
    await senderMigration.up(db.getQueryInterface());
    await senderMigration.up(db.getQueryInterface());

    const modelsPath = require.resolve('../../src/models');
    require.cache[modelsPath] = { id: modelsPath, filename: modelsPath, loaded: true, exports: { sequelize: db } };
    const { WhatsAppRepository } = require('../../src/modules/notifications/repositories/whatsapp.repository');
    const { WhatsAppService } = require('../../src/modules/notifications/channels/whatsapp/whatsapp.service');
    const { WhatsAppWebhookService } = require('../../src/modules/notifications/channels/whatsapp/whatsapp-webhook.service');
    const { WhatsAppMetaError } = require('../../src/modules/notifications/channels/whatsapp/whatsapp-meta.client');
    const { decryptWhatsAppToken } = require('../../src/modules/notifications/channels/whatsapp/whatsapp-credential.util');
    const repo = new WhatsAppRepository();
    const meta = {
      async getObject() { return { id: '111' }; },
      async getPhoneNumbers() { return [{ id: '222' }]; },
      async getTemplates() {
        return [{ id: '333', name: 'order_update', language: 'en_US', category: 'UTILITY',
          status: 'APPROVED', components: [{ type: 'BODY', text: 'Order {{1}}' }] }];
      },
      async sendMessage() { return 'wamid.Test'; },
    };
    process.env.WHATSAPP_ENCRYPTION_KEY = randomBytes(32).toString('base64');
    process.env.WHATSAPP_ENABLED = 'true';
    const service = new WhatsAppService(repo, meta);
    const configuration = { businessAccountId: '111', phoneNumberId: '222',
      displayPhoneNumber: '+12025550123', accessToken: 'test-secret', apiVersion: 'v23.0' };
    const saved = await service.saveConfiguration(7, configuration);
    assert.equal('accessTokenEncrypted' in saved, false);
    const before = await repo.configuration(7);
    assert.notEqual(before.accessTokenEncrypted, 'test-secret');
    await service.testConfiguration(7);
    await service.saveConfiguration(7, { ...configuration, accessToken: undefined, isEnabled: true });
    assert.equal((await repo.configuration(7)).accessTokenEncrypted, before.accessTokenEncrypted);
    await service.syncTemplates(7);
    let templates = await service.listTemplates(7, {});
    assert.equal(templates.length, 1);
    assert.equal(Number(templates[0].isEnabled), 0);
    await service.updateTemplate(7, { templateId: templates[0].id, isEnabled: true });
    await service.syncTemplates(7);
    templates = await service.listTemplates(7, {});
    assert.equal(Number(templates[0].isEnabled), 1);
    await assert.rejects(service.getTemplate(8, templates[0].id), /not found/);
    await assert.rejects(service.configuration(8), /not found/);
    await assert.rejects(service.saveConfiguration(8, configuration), /already connected/);
    const result = await service.sendTemplateMessage(7, {
      recipientPhone: '+12025550123', recipientUserId: 10, templateName: 'order_update',
      languageCode: 'en_US', parameters: ['123'], purpose: 'order',
    });
    assert.equal(result.status, 'SENT');
    await assert.rejects(service.getMessage(8, result.transactionId), /not found/);
    await assert.rejects(service.sendTemplateMessage(7, {
      recipientPhone: '+12025550123', recipientUserId: 11, templateName: 'order_update',
      languageCode: 'en_US', parameters: ['123'], purpose: 'order',
    }), /Recipient user not found/);

    const webhook = new WhatsAppWebhookService(repo);
    const payload = (status, timestamp, messageId = 'wamid.Test') => ({
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ value: { metadata: { phone_number_id: '222' },
        statuses: [{ id: messageId, status, timestamp: String(timestamp) }] } }] }],
    });
    await webhook.accept(payload('read', 200));
    await webhook.accept(payload('read', 200));
    await webhook.accept(payload('failed', 150));
    await webhook.accept(payload('delivered', 180));
    await webhook.accept(payload('delivered', 180, 'wamid.test'));
    const pending = await repo.readyWebhookEventIds(100);
    await repo.applyWebhookEvent(pending[0]);
    await webhook.processPending();
    const message = await service.getMessage(7, result.transactionId);
    assert.equal(message.status, 'READ');
    const [events] = await db.query('SELECT hostId,processedAt FROM wd_whatsapp_webhook_events ORDER BY id');
    assert.equal(events.length, 4);
    assert.equal(events.filter((event) => Number(event.hostId) === 7).length, 3);
    assert.equal(events.filter((event) => event.processedAt === null).length, 1);

    const express = require('express');
    const httpService = new WhatsAppService(repo, { ...meta, async sendMessage() { return 'wamid.http'; } });
    require('../../src/modules/notifications/channels/whatsapp/whatsapp.service').default = httpService;
    require('../../src/modules/notifications/channels/whatsapp/whatsapp-webhook.service').default = webhook;
    process.env.META_APP_SECRET = 'test-secret';
    const app = express();
    app.use('/webhook', require('../../src/modules/notifications/channels/whatsapp/whatsapp-webhook.routes').default);
    app.use(express.json());
    app.use((req, _res, next) => { req.user = { hostId: 7 }; req.context = { isAdminUser: true }; next(); });
    app.use('/admin', require('../../src/routes/v1/admin/whatsapp.routes').default);
    const server = await new Promise((resolve) => {
      const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
    });
    try {
      const base = `http://127.0.0.1:${server.address().port}`;
      const send = await fetch(`${base}/admin/messages/send`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ hostId: 8, recipientPhone: '+12025550123', templateName: 'order_update',
          languageCode: 'en_US', parameters: ['123'], purpose: 'order' }),
      });
      assert.equal(send.status, 200);
      const sent = await send.json();
      assert.equal(sent.data.status, 'SENT');
      const raw = JSON.stringify(payload('read', 400, 'wamid.http'));
      const signature = `sha256=${createHmac('sha256', 'test-secret').update(raw).digest('hex')}`;
      const accepted = await fetch(`${base}/webhook`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature }, body: raw,
      });
      assert.equal(accepted.status, 200);
      await webhook.processPending();
      const response = await fetch(`${base}/admin/messages/get`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ transactionId: sent.data.transactionId }),
      });
      assert.equal((await response.json()).data.status, 'READ');
      assert.equal((await service.getMessage(7, sent.data.transactionId)).hostId, 7);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }

    let attempts = 0;
    const retryService = new WhatsAppService(repo, {
      ...meta,
      async sendMessage() {
        attempts += 1;
        if (attempts === 1) throw new WhatsAppMetaError('Rejected', 'definite', 400, 100);
        return 'wamid.retry';
      },
    });
    const failed = await retryService.sendTemplateMessage(7, {
      recipientPhone: '+12025550123', templateName: 'order_update',
      languageCode: 'en_US', parameters: ['123'], purpose: 'order',
    });
    assert.equal(failed.status, 'FAILED');
    const retried = await retryService.retryMessage(7, failed.transactionId);
    assert.equal(retried.status, 'SENT');
    assert.notEqual(retried.transactionId, failed.transactionId);
    assert.equal((await service.getMessage(7, failed.transactionId)).status, 'FAILED');

    const uncertainService = new WhatsAppService(repo, {
      ...meta, async sendMessage() { throw new WhatsAppMetaError('Timeout', 'ambiguous'); },
    });
    const uncertain = await uncertainService.sendTemplateMessage(7, {
      recipientPhone: '+12025550123', templateName: 'order_update',
      languageCode: 'en_US', parameters: ['123'], purpose: 'order',
    });
    assert.equal(uncertain.status, 'PROCESSING');
    await assert.rejects(uncertainService.retryMessage(7, uncertain.transactionId), /not eligible/);

    const orderedService = new WhatsAppService(repo, { ...meta, async sendMessage() { return 'wamid.time'; } });
    const ordered = await orderedService.sendTemplateMessage(7, {
      recipientPhone: '+12025550123', templateName: 'order_update',
      languageCode: 'en_US', parameters: ['123'], purpose: 'order',
    });
    await webhook.accept(payload('sent', 200, 'wamid.time'));
    await webhook.accept(payload('failed', 150, 'wamid.time'));
    await webhook.processPending();
    assert.equal((await service.getMessage(7, ordered.transactionId)).status, 'SENT');
    await webhook.accept(payload('delivered', 300, 'wamid.time'));
    await webhook.accept(payload('read', 250, 'wamid.time'));
    await webhook.processPending();
    assert.equal((await service.getMessage(7, ordered.transactionId)).status, 'READ');

    const failedStatusService = new WhatsAppService(repo, { ...meta, async sendMessage() { return 'wamid.failed'; } });
    const failedStatus = await failedStatusService.sendTemplateMessage(7, {
      recipientPhone: '+12025550123', templateName: 'order_update',
      languageCode: 'en_US', parameters: ['123'], purpose: 'order',
    });
    await webhook.accept({
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ value: { metadata: { phone_number_id: '222' }, statuses: [
        { id: 'wamid.failed', status: 'failed', timestamp: '500', errors: [{ code: 131026 }] },
      ] } }] }],
    });
    await webhook.processPending();
    const failedMessage = await service.getMessage(7, failedStatus.transactionId);
    assert.equal(failedMessage.status, 'FAILED');
    assert.equal(failedMessage.errorCode, '131026');
    assert.equal(Number(failedMessage.isRetryable), 1);
    const listed = await service.listMessages(7, { page: 1, limit: 2, status: 'READ', sort: 'ASC' });
    assert.equal(listed.transactions.length, 2);
    assert.equal(listed.pagination.total, 3);
    assert.equal(listed.pagination.totalPages, 2);
    assert.equal((await service.listMessages(8, {})).pagination.total, 0);

    const reportBody = 'Hi {{company_name}}, report for {{report_date}}: present {{employees_present}}, ' +
      'visits {{visits_completed}}, customers {{new_customers}}, orders {{orders_taken}}, amount {{order_amount}}';
    const reportSends = [];
    const reportService = new WhatsAppService(repo, {
      ...meta,
      async getTemplates() {
        return [
          ...(await meta.getTemplates()),
          { id: '334', name: 'daily_report', language: 'en_US', category: 'UTILITY',
            status: 'APPROVED', components: [{ type: 'BODY', text: reportBody }] },
        ];
      },
      async sendMessage(_credentials, _phone, body) {
        reportSends.push(body);
        if (reportSends.length === 1) throw new WhatsAppMetaError('Rejected', 'definite', 400, 100);
        return 'wamid.report';
      },
    });
    await reportService.syncTemplates(7);
    const reportTemplate = (await reportService.listTemplates(7, {})).find((item) => item.templateName === 'daily_report');
    await reportService.updateTemplate(7, { templateId: reportTemplate.id, isEnabled: true });
    const reportFailure = await reportService.sendTemplateMessage(7, {
      recipientPhone: '+12025550123', templateName: 'daily_report', languageCode: 'en_US',
      parameters: { company_name: 'Example Ltd', report_date: '31 December', employees_present: '25',
        visits_completed: '48', new_customers: '6', orders_taken: '12', order_amount: 'INR 1,25,000.00' },
      purpose: 'daily_report',
    });
    assert.equal(reportFailure.status, 'FAILED');
    assert.equal((await reportService.retryMessage(7, reportFailure.transactionId)).status, 'SENT');
    assert.deepEqual(reportSends[1], reportSends[0]);
    assert.deepEqual(reportSends[0].template.components[0].parameters, [
      { type: 'text', parameter_name: 'company_name', text: 'Example Ltd' },
      { type: 'text', parameter_name: 'report_date', text: '31 December' },
      { type: 'text', parameter_name: 'employees_present', text: '25' },
      { type: 'text', parameter_name: 'visits_completed', text: '48' },
      { type: 'text', parameter_name: 'new_customers', text: '6' },
      { type: 'text', parameter_name: 'orders_taken', text: '12' },
      { type: 'text', parameter_name: 'order_amount', text: 'INR 1,25,000.00' },
    ]);

    await Promise.all([
      service.saveConfiguration(7, { ...configuration, accessToken: 'replacement-token', isEnabled: false }),
      service.saveConfiguration(7, { ...configuration, accessToken: undefined, isEnabled: false }),
    ]);
    assert.equal(decryptWhatsAppToken(7, (await repo.configuration(7)).accessTokenEncrypted), 'replacement-token');
    const invalidService = new WhatsAppService(repo, {
      ...meta, async getObject() { throw new WhatsAppMetaError('Invalid token', 'definite', 401, 190); },
    });
    await assert.rejects(invalidService.testConfiguration(7));
    assert.equal((await repo.configuration(7)).connectionStatus, 'ERROR');
    assert.equal(Number((await repo.configuration(7)).isEnabled), 0);
    await service.saveConfiguration(7, { ...configuration, accessToken: undefined, businessAccountId: '444' });
    assert.equal(Number((await repo.configuration(7)).isEnabled), 0);
    assert.equal((await service.getTemplate(7, templates[0].id)).metaStatus, 'UNKNOWN');
    await assert.rejects(migration.down(), /Cannot automatically remove/);
  } finally {
    if (db) await db.close();
    await connection.close();
  }
});
