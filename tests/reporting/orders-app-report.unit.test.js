require('ts-node/register/transpile-only');

const test = require('node:test');
const assert = require('node:assert/strict');
const repository = require('../../src/modules/reporting/repositories/orders-app-report.repository').default;
const hostSettings = require('../../src/shared/utils/host-settings.util');
const controller = require('../../src/modules/reporting/controllers/report.app.controller').default;

test('app order createdAt uses fixed 24-hour format while other fields use host settings', async (t) => {
  const timestamp = Date.parse('2026-12-18T14:48:00Z') / 1000;
  const query = t.mock.method(repository, 'getOrdersReport', async () => ({
    data: [
      { toJSON: () => ({ createdAt: String(timestamp), orderTime: timestamp, visit: { createdAt: timestamp } }) },
      { createdAt: timestamp * 1000, orderTime: timestamp },
      { createdAt: null },
    ],
  }));
  const settings = t.mock.method(hostSettings, 'getHostDateTimeSettings', async () => ({
    timeZone: 'Asia/Kolkata',
    dateTimeFormat: 'MM-DD-YYYY hh:mm A',
    dateFormat: 'MM-DD-YYYY',
    timeFormat: 'hh:mm A',
  }));
  const result = {};
  const request = { hostId: 42, userId: 7, filter: {} };

  await controller.getOrders(
    { body: request },
    { json: (payload) => { result.body = payload; } },
    (error) => { result.error = error; }
  );

  assert.ifError(result.error);
  assert.equal(result.body.success, true);
  assert.equal(result.body.message, 'Orders report retrieved successfully');
  assert.deepEqual(result.body.data.orders, [
    { createdAt: '18/12/2026 20:18', orderTime: '12-18-2026 08:18 PM', visit: { createdAt: '12-18-2026 08:18 PM' } },
    { createdAt: '18/12/2026 20:18', orderTime: '12-18-2026 08:18 PM' },
    { createdAt: null },
  ]);
  assert.deepEqual(query.mock.calls[0].arguments[0], request);
  assert.equal(settings.mock.calls[0].arguments[0], 42);
});

test('app order createdAt retains the configured timezone across date boundaries', async (t) => {
  const timestamp = Date.parse('2026-12-18T01:03:00Z') / 1000;
  t.mock.method(repository, 'getOrdersReport', async () => ({ data: [{ createdAt: timestamp }] }));
  t.mock.method(hostSettings, 'getHostDateTimeSettings', async () => ({
    timeZone: 'America/New_York',
    dateTimeFormat: 'YYYY-MM-DD hh:mm A',
    dateFormat: 'YYYY-MM-DD',
    timeFormat: 'hh:mm A',
  }));
  const result = {};

  await controller.getOrders(
    { body: { hostId: 42, userId: 7, filter: {} } },
    { json: (payload) => { result.body = payload; } },
    (error) => { result.error = error; }
  );

  assert.ifError(result.error);
  assert.equal(result.body.data.orders[0].createdAt, '17/12/2026 20:03');
});
