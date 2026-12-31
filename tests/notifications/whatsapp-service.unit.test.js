const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { encryptWhatsAppToken } = require('../../src/modules/notifications/channels/whatsapp/whatsapp-credential.util');
const { WhatsAppMetaError } = require('../../src/modules/notifications/channels/whatsapp/whatsapp-meta.client');
const { WhatsAppService } = require('../../src/modules/notifications/channels/whatsapp/whatsapp.service');
const { WhatsAppWebhookService } = require('../../src/modules/notifications/channels/whatsapp/whatsapp-webhook.service');

process.env.WHATSAPP_ENCRYPTION_KEY = randomBytes(32).toString('base64');
process.env.WHATSAPP_ENABLED = 'true';

function fixture(metaFailure) {
  const calls = [];
  const config = {
    id: 4, hostId: 7, businessAccountId: '111', phoneNumberId: '222', displayPhoneNumber: '+12025550123',
    accessTokenEncrypted: encryptWhatsAppToken(7, 'secret-value'), tokenExpiresAt: null, apiVersion: 'v23.0',
    connectionStatus: 'CONNECTED', isEnabled: 1,
  };
  const template = {
    id: 9, hostId: 7, configurationId: 4, templateName: 'order_update', languageCode: 'en_US',
    metaStatus: 'APPROVED', isEnabled: 1, bodyText: 'Order {{1}}', components: [{ type: 'BODY', text: 'Order {{1}}' }],
  };
  const repo = {
    async configuration(hostId) { calls.push(['configuration', hostId]); return hostId === 7 ? config : null; },
    async template(hostId) { calls.push(['template', hostId]); return hostId === 7 ? template : null; },
    async userExists(hostId, userId) { calls.push(['userExists', hostId, userId]); return hostId === 7 && userId === 8; },
    async createTransaction(value) { calls.push(['create', value]); return 55; },
    async updateTransaction(hostId, transactionId, value) { calls.push(['update', hostId, transactionId, value]); },
  };
  const meta = {
    async sendMessage(credentials, phoneId, body) {
      calls.push(['send', phoneId, body, credentials.accessToken]);
      if (metaFailure) throw metaFailure;
      return 'wamid.example';
    },
  };
  const input = {
    recipientPhone: '+12025550123', recipientUserId: 8, templateName: 'order_update',
    languageCode: 'en_US', purpose: 'order', parameters: ['123'],
  };
  return { service: new WhatsAppService(repo, meta), calls, config, template, input, repo };
}

test('message sending records a tenant-scoped attempt and Meta acceptance', async () => {
  const f = fixture();
  const result = await f.service.sendTemplateMessage(7, f.input);
  assert.equal(result.status, 'SENT');
  assert.equal(result.transactionId, 55);
  assert.deepEqual(f.calls.filter((call) => call[0] === 'update').map((call) => call[3].status), ['PROCESSING', 'SENT']);
  const payload = f.calls.find((call) => call[0] === 'create')[1];
  assert.equal(payload.hostId, 7);
  assert.equal(payload.status, 'PENDING');
  assert.equal(JSON.stringify(payload).includes('secret-value'), false);
  assert.equal(f.calls.find((call) => call[0] === 'send')[2].template.components[0].parameters[0].text, '123');
});

test('named BODY parameters are sent to Meta by name and stored for retry', async () => {
  const f = fixture();
  f.template.bodyText = 'Hi {{company_name}}, report for {{report_date}}';
  f.template.components = [{ type: 'BODY', text: f.template.bodyText }];
  f.input.parameters = { report_date: '31 December', company_name: 'Example Ltd' };

  const result = await f.service.sendTemplateMessage(7, f.input);
  assert.equal(result.status, 'SENT');
  const expected = [
    { type: 'text', parameter_name: 'company_name', text: 'Example Ltd' },
    { type: 'text', parameter_name: 'report_date', text: '31 December' },
  ];
  assert.deepEqual(f.calls.find((call) => call[0] === 'send')[2].template.components[0].parameters, expected);
  assert.deepEqual(f.calls.find((call) => call[0] === 'create')[1].messageBody.template.components[0].parameters, expected);
});

test('invalid named parameters and mixed placeholder formats do not create or send a message', async () => {
  for (const [body, parameters] of [
    ['Hi {{company_name}}', {}],
    ['Hi {{company_name}}', { company_name: 'Example', extra: 'unexpected' }],
    ['Hi {{company_name}}', { company_name: 42 }],
    ['Hi {{company_name}}', { company_name: 'x'.repeat(1025) }],
    ['Hi {{company_name}}', ['Example']],
    ['Hi {{1}}', { 1: 'Example' }],
    ['Hi {{company_name}} {{1}}', { company_name: 'Example' }],
    ['Hi {{Company}}', { Company: 'Example' }],
  ]) {
    const f = fixture();
    f.template.bodyText = body;
    f.template.components = [{ type: 'BODY', text: body }];
    f.input.parameters = parameters;
    await assert.rejects(f.service.sendTemplateMessage(7, f.input));
    assert.equal(f.calls.some((call) => call[0] === 'create' || call[0] === 'send'), false);
  }
});

test('retry preserves both named and numbered parameter payloads', async () => {
  for (const named of [false, true]) {
    const f = fixture();
    if (named) {
      f.template.bodyText = 'Report for {{company_name}}';
      f.template.components = [{ type: 'BODY', text: f.template.bodyText }];
      f.input.parameters = { company_name: 'Example Ltd' };
    }
    await f.service.sendTemplateMessage(7, f.input);
    const original = f.calls.find((call) => call[0] === 'create')[1];
    f.repo.transaction = async () => ({
      ...original, id: 55, status: 'FAILED', isRetryable: true,
      messageBody: JSON.stringify(original.messageBody),
    });
    const result = await f.service.retryMessage(7, 55);
    assert.equal(result.status, 'SENT');
    const sends = f.calls.filter((call) => call[0] === 'send');
    assert.deepEqual(sends[1][2], sends[0][2]);
  }
});

test('retry rejects malformed stored named parameters', async () => {
  for (const parameters of [
    [{ parameter_name: 'company_name', text: 'Example' }, { text: 'missing name' }],
    [{ parameter_name: 'company_name', text: 'Example' }, { parameter_name: 'company_name', text: 'duplicate' }],
  ]) {
    const f = fixture();
    f.repo.transaction = async () => ({
      ...f.input, id: 55, templateId: 9, status: 'FAILED', isRetryable: true,
      messageBody: { template: { components: [{ type: 'body', parameters }] } },
    });
    await assert.rejects(f.service.retryMessage(7, 55), /Stored WhatsApp parameters are invalid/);
    assert.equal(f.calls.some((call) => call[0] === 'create' || call[0] === 'send'), false);
  }
});

test('disabled, unapproved, cross-host and malformed sends never call Meta', async () => {
  for (const change of [
    (f) => { f.config.isEnabled = 0; },
    (f) => { f.template.metaStatus = 'PENDING'; },
    (f) => { f.template.isEnabled = 0; },
    (f) => { f.input.parameters = []; },
    (f) => { f.input.recipientUserId = 99; },
  ]) {
    const f = fixture(); change(f);
    await assert.rejects(f.service.sendTemplateMessage(7, f.input));
    assert.equal(f.calls.some((call) => call[0] === 'send'), false);
  }
  const f = fixture();
  await assert.rejects(f.service.sendTemplateMessage(8, f.input));
  assert.equal(f.calls.some((call) => call[0] === 'send'), false);
});

test('feature flag blocks direct service sends', async () => {
  const f = fixture();
  const previous = process.env.WHATSAPP_ENABLED;
  process.env.WHATSAPP_ENABLED = 'false';
  try {
    await assert.rejects(f.service.sendTemplateMessage(7, f.input), /not enabled/);
    assert.equal(f.calls.some((call) => call[0] === 'send'), false);
  } finally {
    process.env.WHATSAPP_ENABLED = previous;
  }
});

test('provider failures distinguish safe explicit failures from unknown outcomes', async () => {
  for (const [failure, expected, retryable] of [
    [new WhatsAppMetaError('test', 'definite', 400, 100), 'FAILED', true],
    [new WhatsAppMetaError('test', 'ambiguous'), 'PROCESSING', false],
  ]) {
    const f = fixture(failure);
    const result = await f.service.sendTemplateMessage(7, f.input);
    assert.equal(result.status, expected);
    const final = f.calls.filter((call) => call[0] === 'update').at(-1)[3];
    assert.equal(final.isRetryable, retryable);
  }
});

test('configuration responses never expose the encrypted or plaintext token', async () => {
  const f = fixture();
  const result = await f.service.configuration(7);
  assert.equal('accessTokenEncrypted' in result, false);
  assert.equal(JSON.stringify(result).includes('secret-value'), false);
});

test('webhook acceptance keeps valid statuses when another event is malformed', async () => {
  let saved;
  const service = new WhatsAppWebhookService({ async persistWebhookEvents(events) { saved = events; } });
  const count = await service.accept({
    object: 'whatsapp_business_account',
    entry: [{ changes: [{ value: { metadata: { phone_number_id: '222' }, statuses: [
      { id: 'wamid.example', status: 'delivered', timestamp: '12345', nested: { accessToken: 'do-not-store' } },
      { id: null, status: 'read', timestamp: 'bad' },
    ] } }] }],
  });
  assert.equal(count, 1);
  assert.equal(saved[0].phoneNumberId, '222');
  assert.equal(saved[0].metaMessageId, 'wamid.example');
  assert.equal(saved[0].eventType, 'delivered');
  assert.equal(saved[0].payload.nested.accessToken, '[redacted]');
});
