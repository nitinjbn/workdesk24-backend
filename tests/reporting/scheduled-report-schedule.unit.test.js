require('ts-node/register/transpile-only');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const moment = require('moment-timezone');
const { ScheduledReportScheduleService } = require('../../src/modules/reporting/services/scheduled-report-schedule.service');

const input = {
  reportType: 'BUSINESS_SUMMARY', frequency: 'DAILY', scheduleTime: '18:00',
  timeZone: 'Asia/Kolkata', reportFilters: {}, isEnabled: true,
  recipients: [{ recipientPhone: '+12025550123', recipientUserId: 10 }],
};

test('schedule validates and stores the next local occurrence with recipient snapshots', async () => {
  let saved;
  const service = new ScheduledReportScheduleService({
    async save(hostId, actorId, value, now) { saved = { hostId, actorId, value, now }; return 45; },
  });
  const now = moment.tz('2026-03-01 17:00', 'YYYY-MM-DD HH:mm', input.timeZone).unix();
  assert.deepEqual(await service.save(7, 10, input, now), { scheduleId: 45 });
  assert.equal(saved.hostId, 7);
  assert.equal(saved.actorId, 10);
  assert.equal(saved.value.nextRunAt, moment.tz('2026-03-01 18:00', 'YYYY-MM-DD HH:mm', input.timeZone).unix());
  assert.equal(saved.value.recipients[0].recipientPhone, '+12025550123');
  assert.equal(saved.value.recipients[0].isEnabled, true);
});

test('schedule rejects invalid timing, unsupported filters, and malformed recipients', async () => {
  const service = new ScheduledReportScheduleService({ async save() { throw new Error('must not save'); } });
  for (const invalid of [
    { timeZone: 'invalid/zone' },
    { scheduleTime: '25:00' },
    { frequency: 'WEEKLY', dayOfWeek: 7 },
    { frequency: 'MONTHLY', dayOfMonth: 32 },
    { frequency: 'DAILY', dayOfWeek: 1 },
    { reportFilters: { userId: 10 } },
    { recipients: [{ recipientPhone: '555' }] },
    { recipients: [{ id: 2, recipientPhone: '+12025550123' }] },
    { isEnabled: 'true' },
  ]) {
    await assert.rejects(service.save(7, 10, { ...input, ...invalid }, 1760000000), (error) => error.statusCode === 400);
  }
});

test('schedule list validates sort and pagination before repository access', async () => {
  const service = new ScheduledReportScheduleService({ async list() { throw new Error('must not list'); } });
  await assert.rejects(service.list(7, { sort: 'DESC; DROP TABLE wd_hosts' }), (error) => error.statusCode === 400);
  await assert.rejects(service.list(7, { limit: 101 }), (error) => error.statusCode === 400);
});
