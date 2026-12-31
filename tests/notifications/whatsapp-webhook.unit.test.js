const test = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { verifyWhatsAppSignature, advanceWhatsAppStatus } =
  require('../../src/modules/notifications/channels/whatsapp/whatsapp-webhook.util');

test('webhook signature is checked against the exact raw body', () => {
  const body = Buffer.from('{"status": "read"}');
  const signature = `sha256=${createHmac('sha256', 'test-secret').update(body).digest('hex')}`;
  assert.equal(verifyWhatsAppSignature(body, signature, 'test-secret'), true);
  assert.equal(verifyWhatsAppSignature(Buffer.from('{"status":"read"}'), signature, 'test-secret'), false);
  assert.equal(verifyWhatsAppSignature(body, 'sha256=bad', 'test-secret'), false);
  assert.throws(() => verifyWhatsAppSignature(body, signature, ''), /META_APP_SECRET/);
});

test('status updates are monotonic and successful delivery is not overwritten by failure', () => {
  assert.equal(advanceWhatsAppStatus('READ', 'DELIVERED'), 'READ');
  assert.equal(advanceWhatsAppStatus('READ', 'FAILED'), 'READ');
  assert.equal(advanceWhatsAppStatus('FAILED', 'SENT'), 'FAILED');
  assert.equal(advanceWhatsAppStatus('FAILED', 'DELIVERED'), 'DELIVERED');
  assert.equal(advanceWhatsAppStatus('SENT', 'FAILED'), 'FAILED');
  assert.equal(advanceWhatsAppStatus('DELIVERED', 'READ'), 'READ');
});
