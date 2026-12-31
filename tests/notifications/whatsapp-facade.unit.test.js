require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');

test('notification facade sends WhatsApp through the centralized service', async () => {
  const servicePath = require.resolve('../../src/modules/notifications/channels/whatsapp/whatsapp.service');
  let call;
  require.cache[servicePath] = {
    id: servicePath, filename: servicePath, loaded: true,
    exports: { __esModule: true, default: {
      async sendTemplateMessage(hostId, payload) {
        call = { hostId, payload };
        return { transactionId: 5, status: 'SENT', metaMessageId: 'wamid.example' };
      },
    } },
  };
  const facade = require('../../src/modules/notifications/NotificationFacade').default;
  const result = await facade.send({
    channel: 'WHATSAPP',
    payload: { hostId: 7, recipientPhone: '+12025550123', templateName: 'order',
      languageCode: 'en_US', parameters: [], purpose: 'order' },
  });
  assert.equal(result.success, true);
  assert.equal(result.transactionId, 5);
  assert.equal(call.hostId, 7);
  assert.equal('hostId' in call.payload, false);
  const invalid = await facade.send({ channel: 'WHATSAPP', payload: {} });
  assert.equal(invalid.success, false);
});
