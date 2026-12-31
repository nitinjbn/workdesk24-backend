const test = require('node:test');
const assert = require('node:assert/strict');
const { WhatsAppMetaClient, WhatsAppMetaError } =
  require('../../src/modules/notifications/channels/whatsapp/whatsapp-meta.client');

const credentials = { apiVersion: 'v23.0', accessToken: 'test-token' };
const response = (status, data) => ({ ok: status >= 200 && status < 300, status, json: async () => data });

test('template sync follows cursors on the fixed Meta origin', async () => {
  const calls = [];
  const client = new WhatsAppMetaClient(async (url) => {
    calls.push(url);
    if (calls.length === 1) return response(200, {
      data: [{ id: 'one' }],
      paging: { next: 'https://untrusted.invalid/', cursors: { after: 'cursor1' } },
    });
    return response(200, { data: [{ id: 'two' }] });
  });
  assert.deepEqual(await client.getTemplates(credentials, '123'), [{ id: 'one' }, { id: 'two' }]);
  assert.equal(calls[1].origin, 'https://graph.facebook.com');
  assert.equal(calls[1].searchParams.get('after'), 'cursor1');
});

test('template sync rejects repeated pagination cursors', async () => {
  const client = new WhatsAppMetaClient(async () => response(200, {
    data: [], paging: { next: 'present', cursors: { after: 'repeated' } },
  }));
  await assert.rejects(client.getTemplates(credentials, '123'), /invalid pagination/);
});

test('message timeouts and server errors are ambiguous, but rejections are definite', async () => {
  const timeout = new WhatsAppMetaClient(async () => { throw new Error('test token must not escape'); });
  await assert.rejects(timeout.sendMessage(credentials, '123', {}), (error) =>
    error instanceof WhatsAppMetaError && error.outcome === 'ambiguous' && !error.message.includes('test token'));

  const serverFailure = new WhatsAppMetaClient(async () => response(503, { error: { code: 2 } }));
  await assert.rejects(serverFailure.sendMessage(credentials, '123', {}), (error) =>
    error.outcome === 'ambiguous' && error.metaCode === 2);

  const rejected = new WhatsAppMetaClient(async () => response(400, { error: { code: 100 } }));
  await assert.rejects(rejected.sendMessage(credentials, '123', {}), (error) =>
    error.outcome === 'definite' && error.metaCode === 100);
});

test('message acceptance requires a Meta message ID', async () => {
  const invalid = new WhatsAppMetaClient(async () => response(200, {}));
  await assert.rejects(invalid.sendMessage(credentials, '123', {}), (error) => error.outcome === 'ambiguous');
  const valid = new WhatsAppMetaClient(async () => response(200, { messages: [{ id: 'wamid.example' }] }));
  assert.equal(await valid.sendMessage(credentials, '123', {}), 'wamid.example');
});
