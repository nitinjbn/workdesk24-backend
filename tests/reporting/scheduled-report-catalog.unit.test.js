require('ts-node/register/transpile-only');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ScheduledReportCatalogService } = require('../../src/modules/reporting/services/scheduled-report-catalog.service');

test('catalog accepts only known report types and valid template metadata', async () => {
  let saved;
  const service = new ScheduledReportCatalogService({ async save(input) { saved = input; } });
  const input = {
    reportType: 'BUSINESS_SUMMARY', templateName: 'daily_business_report',
    languageCode: 'en_US', senderType: 'WORKDESK24', isEnabled: true,
  };
  await service.save(input);
  assert.deepEqual(saved, input);
  for (const invalid of [
    { reportType: 'CUSTOM_QUERY' },
    { templateName: 'not valid' },
    { languageCode: 'invalid!' },
    { senderType: 'OTHER' },
    { isEnabled: 'true' },
  ]) {
    await assert.rejects(service.save({ ...input, ...invalid }), (error) => error.statusCode === 400);
  }
});

test('platform sender requires an explicit positive host ID', async () => {
  let hostId;
  const service = new ScheduledReportCatalogService({ async savePlatformHost(value) { hostId = value; } });
  await service.savePlatformHost({ platformHostId: 7 });
  assert.equal(hostId, 7);
  for (const value of [0, -1, 1.5, '7', null, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(service.savePlatformHost({ platformHostId: value }), (error) => error.statusCode === 400);
  }
});

test('catalog lists distinguish super-admin and enabled-only reads', async () => {
  const calls = [];
  const service = new ScheduledReportCatalogService({ async list(enabledOnly) { calls.push(enabledOnly); return []; } });
  await service.list(false);
  await service.list(true);
  assert.deepEqual(calls, [false, true]);
});
