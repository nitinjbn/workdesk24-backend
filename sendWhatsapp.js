const WHATSAPP_BUSINESS_PHONE_NUMBER_ID = '1467062939822809';
const API_VERSION = 'v23.0';
const phoneNumber = '+918826019950';
const ACCESS_TOKEN =
  'EAAdBLXk1KzABTJ2WKmmrq2tTJEP8oSKrktROnVkbZAyV4X3JJuW1rIokXZCZAPnxnU2ZC3VdzO5HRv0QiqPJnJ2bqYZASdhCJKV08jyAnKJYDSn8LNYfcJzlujLfVBjXlCp976hdndieK8G0EMZAGLZBGqBrJqqURv8nZBVZAmB0sYuZCspxZApWZC5B7VrSgXwVwynivyEG7KgabePNuZB7uhop4jrNvUzZBMrPvZAZCYUmxbcXTudS9fx7Lqs8FZAQ8C4mPJowXC03CfaxIQZAV0tuaDZBmby92MX';
const url = `https://graph.facebook.com/${API_VERSION}/${WHATSAPP_BUSINESS_PHONE_NUMBER_ID}/messages`;
const headers = {
  Authorization: `Bearer ${ACCESS_TOKEN}`,
  'Content-Type': 'application/json',
};
const body = {
  messaging_product: 'whatsapp',
  to: phoneNumber,
  type: 'template',
  template: {
    name: 'hello_world',
    language: { code: 'en_US' },
  },
};
const response = await globalThis.fetch(url, {
  method: 'POST',
  headers,
  body: JSON.stringify(body),
});
const data = await response.json();
globalThis.console.log(data);
