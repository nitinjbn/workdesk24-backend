require('dotenv/config');

async function main() {
  const { WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_ACCESS_TOKEN, WHATSAPP_TEST_RECIPIENT, META_GRAPH_API_VERSION } = process.env;
  if (!WHATSAPP_PHONE_NUMBER_ID || !WHATSAPP_ACCESS_TOKEN || !WHATSAPP_TEST_RECIPIENT || !META_GRAPH_API_VERSION) {
    throw new Error('WhatsApp test phone ID, access token, recipient, and Graph API version are required.');
  }
  if (!/^\d+$/.test(WHATSAPP_PHONE_NUMBER_ID) || !/^v\d+\.\d+$/.test(META_GRAPH_API_VERSION)) {
    throw new Error('Invalid WhatsApp phone ID or Graph API version.');
  }

  const response = await fetch(
    `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${WHATSAPP_PHONE_NUMBER_ID}/messages`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${WHATSAPP_ACCESS_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: WHATSAPP_TEST_RECIPIENT,
        type: 'template',
        template: { name: 'hello_world', language: { code: 'en_US' } },
      }),
      signal: AbortSignal.timeout(15000),
    }
  );
  if (!response.ok) {
    throw new Error(`WhatsApp API request failed with HTTP ${response.status}.`);
  }
  console.log('WhatsApp test message accepted.');
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'WhatsApp test request failed.');
  process.exitCode = 1;
});
