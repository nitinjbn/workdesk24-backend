const test = require('node:test');
const assert = require('node:assert/strict');
const moment = require('moment-timezone');
const { rollingBeatDays, beatRevisionForDay, isBeatCycle, beatVisitIsEligible } =
  require('../../src/modules/staff/services/beat-plan-recurrence');

const zone = 'America/New_York';
const day = (date) => moment.tz(date, 'YYYY-MM-DD', true, zone).startOf('day').unix();

test('rolling window includes today and respects resume floor across DST', () => {
  const now = moment.tz('2026-03-07 17:00', 'YYYY-MM-DD HH:mm', zone).unix();
  const days = rollingBeatDays(now, zone);
  assert.equal(days.length, 30);
  assert.equal(days[0], day('2026-03-07'));
  assert.equal(days[29], day('2026-04-05'));
  assert.equal(days[2] - days[1], 23 * 60 * 60);
  assert.equal(rollingBeatDays(now, zone, day('2026-03-12'))[0], day('2026-03-12'));
});

test('weekly ISO weekdays and intervals use the original calendar anchor', () => {
  const weekly = { id: 1, effectiveDate: day('2026-03-01'), recurrenceType: 'WEEKLY', dayOfWeek: 7 };
  assert.equal(isBeatCycle(day('2026-03-08'), day('2026-03-01'), zone, weekly), true);
  assert.equal(isBeatCycle(day('2026-03-09'), day('2026-03-01'), zone, weekly), false);
  const interval = { id: 2, effectiveDate: day('2026-03-08'), recurrenceType: 'INTERVAL', intervalDays: 15 };
  assert.equal(isBeatCycle(day('2026-03-16'), day('2026-03-01'), zone, interval), true);
  assert.equal(isBeatCycle(day('2026-03-23'), day('2026-03-01'), zone, interval), false);
  assert.equal(isBeatCycle(day('2026-03-16'), day('2026-03-01'), zone, { ...interval, endDate: day('2026-03-15') }), false);
});

test('effective revisions choose the most recent date and ID', () => {
  const revisions = [
    { id: 1, effectiveDate: day('2026-03-01'), recurrenceType: 'INTERVAL', intervalDays: 15 },
    { id: 2, effectiveDate: day('2026-03-10'), recurrenceType: 'INTERVAL', intervalDays: 10 },
    { id: 3, effectiveDate: day('2026-03-10'), recurrenceType: 'INTERVAL', intervalDays: 20 },
  ];
  assert.equal(beatRevisionForDay(revisions, day('2026-03-09')).id, 1);
  assert.equal(beatRevisionForDay(revisions, day('2026-03-10')).id, 3);
  assert.equal(beatRevisionForDay(revisions, day('2026-02-28')), null);
});

test('eligibility respects local timed and untimed deadlines', () => {
  const scheduled = day('2026-03-08');
  const at = moment.tz('2026-03-08 10:30', 'YYYY-MM-DD HH:mm', zone).unix();
  assert.equal(beatVisitIsEligible(scheduled, '10:30', zone, at), true);
  assert.equal(beatVisitIsEligible(scheduled, '10:30', zone, at + 1), false);
  assert.equal(beatVisitIsEligible(scheduled, null, zone, day('2026-03-09') - 1), true);
  assert.equal(beatVisitIsEligible(scheduled, null, zone, day('2026-03-09')), false);
  assert.throws(() => beatVisitIsEligible(scheduled, '02:30', zone, at), /does not exist/);
});
