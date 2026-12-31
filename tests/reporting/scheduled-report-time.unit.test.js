require('ts-node/register/transpile-only');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const moment = require('moment-timezone');
const {
  nextScheduledReportTime,
  scheduledReportPeriod,
} = require('../../src/modules/reporting/utils/scheduled-report-time.util');

function unix(value, zone) {
  return moment.tz(value, 'YYYY-MM-DD HH:mm', zone).unix();
}

test('monthly schedules use the last day in shorter months and recover their requested day', () => {
  const timing = { frequency: 'MONTHLY', scheduleTime: '09:00', timeZone: 'Asia/Kolkata', dayOfMonth: 31 };
  const february = nextScheduledReportTime(timing, unix('2025-01-31 09:00', timing.timeZone));
  assert.equal(february, unix('2025-02-28 09:00', timing.timeZone));
  assert.equal(nextScheduledReportTime(timing, february), unix('2025-03-31 09:00', timing.timeZone));
});

test('daily schedules handle a daylight saving gap and use the scheduled local time the next day', () => {
  const timing = { frequency: 'DAILY', scheduleTime: '02:30', timeZone: 'America/New_York' };
  const spring = nextScheduledReportTime(timing, unix('2025-03-08 02:30', timing.timeZone));
  assert.equal(moment.unix(spring).tz(timing.timeZone).format('YYYY-MM-DD HH:mm'), '2025-03-09 03:30');
  assert.equal(nextScheduledReportTime(timing, spring), unix('2025-03-10 02:30', timing.timeZone));
});

test('weekly schedules use the earlier occurrence of a repeated local time', () => {
  const timing = { frequency: 'WEEKLY', scheduleTime: '01:30', timeZone: 'America/New_York', dayOfWeek: 0 };
  const first = nextScheduledReportTime(timing, unix('2025-11-02 00:00', timing.timeZone));
  assert.equal(moment.unix(first).tz(timing.timeZone).format('Z'), '-04:00');
  assert.equal(nextScheduledReportTime(timing, first), unix('2025-11-09 01:30', timing.timeZone));
});

test('periods use the scheduled occurrence and configured time zone', () => {
  const zone = 'Asia/Kolkata';
  const scheduledFor = unix('2025-03-05 18:00', zone);
  assert.deepEqual(scheduledReportPeriod('DAILY', scheduledFor, zone), {
    start: unix('2025-03-05 00:00', zone), end: scheduledFor,
  });
  assert.deepEqual(scheduledReportPeriod('WEEKLY', scheduledFor, zone), {
    start: unix('2025-02-24 00:00', zone), end: unix('2025-03-03 00:00', zone) - 1,
  });
  assert.deepEqual(scheduledReportPeriod('MONTHLY', scheduledFor, zone), {
    start: unix('2025-02-01 00:00', zone), end: unix('2025-03-01 00:00', zone) - 1,
  });
});

test('rejects invalid time zones, recurrence fields, and times', () => {
  const timing = { frequency: 'DAILY', scheduleTime: '09:00', timeZone: 'UTC' };
  assert.throws(() => nextScheduledReportTime({ ...timing, timeZone: 'not/a-zone' }, 1));
  assert.throws(() => nextScheduledReportTime({ ...timing, scheduleTime: '24:00' }, 1));
  assert.throws(() => nextScheduledReportTime({ ...timing, frequency: 'WEEKLY', dayOfWeek: 7 }, 1));
  assert.throws(() => nextScheduledReportTime({ ...timing, frequency: 'MONTHLY', dayOfMonth: 0 }, 1));
});
