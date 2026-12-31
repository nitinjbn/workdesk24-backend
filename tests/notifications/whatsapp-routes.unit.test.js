require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const express = require('express');

async function listen(app, context) {
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  context.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

test('webhook verifies the raw bytes and public challenge', async (context) => {
  const previous = { ...process.env };
  process.env.WHATSAPP_ENABLED = 'true';
  process.env.META_APP_SECRET = 'test-secret';
  process.env.META_WEBHOOK_VERIFY_TOKEN = 'test-verify';
  context.after(() => {
    for (const key of ['WHATSAPP_ENABLED', 'META_APP_SECRET', 'META_WEBHOOK_VERIFY_TOKEN']) {
      if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key];
    }
  });
  const servicePath = require.resolve('../../src/modules/notifications/channels/whatsapp/whatsapp-webhook.service');
  let received;
  require.cache[servicePath] = {
    id: servicePath, filename: servicePath, loaded: true,
    exports: { __esModule: true, default: { async accept(body) { received = body; } } },
  };
  const routes = require('../../src/modules/notifications/channels/whatsapp/whatsapp-webhook.routes').default;
  const app = express();
  app.use('/api/v1/webhooks/whatsapp', routes);
  app.use(express.json());
  const base = await listen(app, context);
  const verified = await fetch(`${base}/api/v1/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=test-verify&hub.challenge=123`);
  assert.equal(verified.status, 200);
  assert.equal(await verified.text(), '123');
  const denied = await fetch(`${base}/api/v1/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=123`);
  assert.equal(denied.status, 403);
  const raw = '{ "object": "whatsapp_business_account", "entry": [] }\n';
  const signature = `sha256=${createHmac('sha256', 'test-secret').update(raw).digest('hex')}`;
  const accepted = await fetch(`${base}/api/v1/webhooks/whatsapp`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature }, body: raw,
  });
  assert.equal(accepted.status, 200);
  assert.deepEqual(received, { object: 'whatsapp_business_account', entry: [] });
  received = undefined;
  const rejected = await fetch(`${base}/api/v1/webhooks/whatsapp`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature }, body: raw.trim(),
  });
  assert.equal(rejected.status, 401);
  assert.equal(received, undefined);
});

test('admin routes reject team leaders and derive the host from authentication', async (context) => {
  const previous = process.env.WHATSAPP_ENABLED;
  process.env.WHATSAPP_ENABLED = 'true';
  context.after(() => { if (previous === undefined) delete process.env.WHATSAPP_ENABLED; else process.env.WHATSAPP_ENABLED = previous; });
  const servicePath = require.resolve('../../src/modules/notifications/channels/whatsapp/whatsapp.service');
  let host;
  require.cache[servicePath] = {
    id: servicePath, filename: servicePath, loaded: true,
    exports: { __esModule: true, default: { async configuration(hostId) { host = hostId; return { hostId }; } } },
  };
  const routes = require('../../src/routes/v1/admin/whatsapp.routes').default;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { hostId: 7 };
    req.context = { isAdminUser: req.get('x-full-admin') === 'yes' };
    next();
  });
  app.use('/whatsapp', routes);
  const base = await listen(app, context);
  const request = (admin) => fetch(`${base}/whatsapp/configuration/get`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-full-admin': admin },
    body: JSON.stringify({ hostId: 999 }),
  });
  assert.equal((await request('no')).status, 403);
  assert.equal((await request('yes')).status, 200);
  assert.equal(host, 7);
});
