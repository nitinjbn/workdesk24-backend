const test = require('node:test');
const assert = require('node:assert/strict');
const moment = require('moment-timezone');
const { rollingBeatDays, beatRevisionForDay, isBeatCycle, beatVisitIsEligible } =
  require('../../src/modules/staff/services/beat-plan-recurrence');
const { beatSchedulesOverlap } = require('../../src/modules/staff/services/beat-plan-conflicts');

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

test('schedule conflicts use actual calendar cycles and bounded date ranges', () => {
  const weekly = (weekday, start, end = null) => ({ startDate: day(start), revisions: [{
    id: 1, effectiveDate: day(start), recurrenceType: 'WEEKLY', dayOfWeek: weekday,
    endDate: end && day(end),
  }] });
  const interval = (days, start, end = null) => ({ startDate: day(start), revisions: [{
    id: 1, effectiveDate: day(start), recurrenceType: 'INTERVAL', intervalDays: days,
    endDate: end && day(end),
  }] });
  const from = day('2026-03-01');
  assert.equal(beatSchedulesOverlap(weekly(1, '2026-03-01'), weekly(3, '2026-03-01'), zone, from), false);
  assert.equal(beatSchedulesOverlap(weekly(1, '2026-03-01'), weekly(1, '2026-03-09'), zone, from), true);
  assert.equal(beatSchedulesOverlap(weekly(1, '2026-03-01', '2026-03-08'), weekly(1, '2026-03-09'), zone, from), false);
  assert.equal(beatSchedulesOverlap(interval(7, '2026-03-02'), interval(7, '2026-03-03'), zone, from), false);
  assert.equal(beatSchedulesOverlap(interval(7, '2026-03-02'), interval(14, '2026-03-09'), zone, from), true);
  assert.equal(beatSchedulesOverlap(weekly(1, '2026-03-01'), interval(2, '2026-03-03'), zone, from), true);
  assert.equal(beatSchedulesOverlap(interval(7, '2026-03-02', '2026-03-08'), weekly(1, '2026-03-09'), zone, from), false);
  assert.equal(beatSchedulesOverlap(interval(2147483647, '2026-03-02'),
    interval(2147483646, '2026-03-03'), zone, from), true);
});

test('schedule conflicts respect future revisions and same-date revision precedence', () => {
  const start = day('2026-03-01');
  const first = { startDate: start, revisions: [
    { id: 1, effectiveDate: start, recurrenceType: 'WEEKLY', dayOfWeek: 1 },
    { id: 2, effectiveDate: day('2026-03-10'), recurrenceType: 'WEEKLY', dayOfWeek: 3 },
    { id: 3, effectiveDate: day('2026-03-10'), recurrenceType: 'WEEKLY', dayOfWeek: 5 },
  ] };
  const other = { startDate: start, revisions: [
    { id: 4, effectiveDate: start, recurrenceType: 'WEEKLY', dayOfWeek: 3 },
  ] };
  assert.equal(beatSchedulesOverlap(first, other, zone, start), false);
  other.revisions[0].dayOfWeek = 5;
  assert.equal(beatSchedulesOverlap(first, other, zone, start), true);
});

test('bounded interval conflict results match generated calendar dates across DST', () => {
  const start = day('2026-03-01');
  const anchor = (offset) => moment.tz('2026-03-01', zone).add(offset, 'days').startOf('day').unix();
  const end = anchor(45);
  for (let first = 2; first <= 8; first++) {
    for (let second = 2; second <= 8; second++) {
      const a = { startDate: start, revisions: [{ id: 1, effectiveDate: start,
        recurrenceType: 'INTERVAL', intervalDays: first, endDate: end }] };
      const b = { startDate: anchor(1), revisions: [{ id: 2, effectiveDate: anchor(1),
        recurrenceType: 'INTERVAL', intervalDays: second, endDate: end }] };
      const expected = Array.from({ length: 46 }, (_, offset) => anchor(offset)).some((date) =>
        isBeatCycle(date, a.startDate, zone, a.revisions[0]) &&
        isBeatCycle(date, b.startDate, zone, b.revisions[0]));
      assert.equal(beatSchedulesOverlap(a, b, zone, start), expected, `${first}/${second}`);
    }
  }
});
