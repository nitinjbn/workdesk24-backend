import moment from 'moment-timezone';
import type { RecurrenceRevision } from './beat-plan-recurrence';

type Schedule = { startDate: number; revisions: readonly RecurrenceRevision[] };
type Segment = { from: bigint; to: bigint | null; phase: bigint; period: bigint };

function dayNumber(timestamp: number, timeZone: string): bigint {
  const date = moment.unix(Number(timestamp)).tz(timeZone).format('YYYY-MM-DD');
  return BigInt(moment.utc(date, 'YYYY-MM-DD', true).valueOf() / 86400000);
}

function segments(schedule: Schedule, timeZone: string, from: bigint): Segment[] {
  const start = dayNumber(schedule.startDate, timeZone);
  const revisions = [...schedule.revisions].sort((a, b) =>
    Number(a.effectiveDate) - Number(b.effectiveDate) || Number(a.id) - Number(b.id));
  if (!revisions.length) throw new Error('Beat Plan schedule has no recurrence revisions');
  return revisions.flatMap((revision, index) => {
    const effective = dayNumber(revision.effectiveDate, timeZone);
    const lower = [start, effective, from].reduce((a, b) => a > b ? a : b);
    const next = revisions[index + 1];
    const nextEnd = next ? dayNumber(next.effectiveDate, timeZone) - 1n : null;
    const configuredEnd = revision.endDate == null ? null : dayNumber(revision.endDate, timeZone);
    const upper = nextEnd === null ? configuredEnd : configuredEnd === null || nextEnd < configuredEnd ? nextEnd : configuredEnd;
    if (upper !== null && lower > upper) return [];
    if (revision.recurrenceType === 'WEEKLY') {
      const weekday = Number(revision.dayOfWeek);
      if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7 || revision.intervalDays != null) {
        throw new Error('Invalid weekly Beat Plan revision');
      }
      return [{ from: lower, to: upper, phase: BigInt(weekday - 4), period: 7n }];
    }
    const interval = Number(revision.intervalDays);
    if (revision.recurrenceType !== 'INTERVAL' || !Number.isSafeInteger(interval) || interval <= 0 ||
        revision.dayOfWeek != null) throw new Error('Invalid interval Beat Plan revision');
    return [{ from: lower, to: upper, phase: start, period: BigInt(interval) }];
  });
}

function mod(value: bigint, divisor: bigint): bigint {
  return (value % divisor + divisor) % divisor;
}

function overlap(a: Segment, b: Segment): boolean {
  const from = a.from > b.from ? a.from : b.from;
  const to = a.to === null ? b.to : b.to === null || a.to < b.to ? a.to : b.to;
  if (to !== null && from > to) return false;
  // Solve the two calendar-day congruences without scanning an unbounded recurrence.
  let r = a.period;
  let nextR = b.period;
  let coefficient = 1n;
  let nextCoefficient = 0n;
  while (nextR !== 0n) {
    const quotient = r / nextR;
    [r, nextR] = [nextR, r - quotient * nextR];
    [coefficient, nextCoefficient] = [nextCoefficient, coefficient - quotient * nextCoefficient];
  }
  const difference = b.phase - a.phase;
  if (difference % r !== 0n) return false;
  const cycle = a.period / r * b.period;
  const phase = a.phase + a.period * mod(difference / r * coefficient, b.period / r);
  const first = from + mod(phase - from, cycle);
  return to === null || first <= to;
}

export function beatSchedulesOverlap(a: Schedule, b: Schedule, timeZone: string, from: number): boolean {
  const lower = dayNumber(from, timeZone);
  const left = segments(a, timeZone, lower);
  const right = segments(b, timeZone, lower);
  return left.some((first) => right.some((second) => overlap(first, second)));
}
