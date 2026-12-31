const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const {
  encryptWhatsAppToken,
  decryptWhatsAppToken,
} = require('../../src/modules/notifications/channels/whatsapp/whatsapp-credential.util');

test('credentials are encrypted with independent nonces and bound to the host', () => {
  const previous = process.env.WHATSAPP_ENCRYPTION_KEY;
  process.env.WHATSAPP_ENCRYPTION_KEY = randomBytes(32).toString('base64');
  try {
    const first = encryptWhatsAppToken(12, 'example-token');
    const second = encryptWhatsAppToken(12, 'example-token');
    assert.notEqual(first, second);
    assert.equal(decryptWhatsAppToken(12, first), 'example-token');
    assert.throws(() => decryptWhatsAppToken(13, first));
    const parts = first.split('.');
    parts[2] = Buffer.alloc(16).toString('base64');
    assert.throws(() => decryptWhatsAppToken(12, parts.join('.')));
  } finally {
    if (previous === undefined) delete process.env.WHATSAPP_ENCRYPTION_KEY;
    else process.env.WHATSAPP_ENCRYPTION_KEY = previous;
  }
});

test('credentials require a valid encryption key', () => {
  const previous = process.env.WHATSAPP_ENCRYPTION_KEY;
  process.env.WHATSAPP_ENCRYPTION_KEY = 'invalid';
  try {
    assert.throws(() => encryptWhatsAppToken(12, 'example-token'), /32-byte key/);
  } finally {
    if (previous === undefined) delete process.env.WHATSAPP_ENCRYPTION_KEY;
    else process.env.WHATSAPP_ENCRYPTION_KEY = previous;
  }
});
