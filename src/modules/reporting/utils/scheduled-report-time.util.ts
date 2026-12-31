import moment from 'moment-timezone';

export type ScheduledReportFrequency = 'DAILY' | 'WEEKLY' | 'MONTHLY';

export interface ScheduledReportTiming {
  frequency: ScheduledReportFrequency;
  scheduleTime: string;
  timeZone: string;
  dayOfWeek?: number | null;
  dayOfMonth?: number | null;
}

export class ScheduledReportTimingError extends Error {}

function validateTiming(timing: ScheduledReportTiming): void {
  if (!['DAILY', 'WEEKLY', 'MONTHLY'].includes(timing.frequency)) {
    throw new ScheduledReportTimingError('Invalid scheduled report frequency.');
  }
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(timing.scheduleTime)) {
    throw new ScheduledReportTimingError('Schedule time must be in HH:mm format.');
  }
  if (!moment.tz.zone(timing.timeZone)) {
    throw new ScheduledReportTimingError('Invalid schedule time zone.');
  }
  if (timing.frequency === 'WEEKLY' &&
      (!Number.isInteger(timing.dayOfWeek) || Number(timing.dayOfWeek) < 0 || Number(timing.dayOfWeek) > 6)) {
    throw new ScheduledReportTimingError('Weekly schedules require a day of week from 0 to 6.');
  }
  if (timing.frequency === 'MONTHLY' &&
      (!Number.isInteger(timing.dayOfMonth) || Number(timing.dayOfMonth) < 1 || Number(timing.dayOfMonth) > 31)) {
    throw new ScheduledReportTimingError('Monthly schedules require a day of month from 1 to 31.');
  }
}

export function nextScheduledReportTime(timing: ScheduledReportTiming, after: number): number {
  validateTiming(timing);
  if (!Number.isSafeInteger(after) || after < 0) throw new Error('Invalid reference time.');

  const date = moment.unix(after).tz(timing.timeZone).startOf('day');
  for (let days = 0; days <= 370; days += 1) {
    const matches = timing.frequency === 'DAILY' ||
      (timing.frequency === 'WEEKLY' && date.day() === timing.dayOfWeek) ||
      (timing.frequency === 'MONTHLY' &&
        date.date() === Math.min(Number(timing.dayOfMonth), date.daysInMonth()));
    if (matches) {
      const localTime = `${date.format('YYYY-MM-DD')} ${timing.scheduleTime}`;
      const candidate = moment.tz(localTime, 'YYYY-MM-DD HH:mm', timing.timeZone).unix();
      if (candidate > after) return candidate;
    }
    date.add(1, 'day');
  }
  throw new Error('Unable to calculate the next report occurrence.');
}

export function scheduledReportPeriod(
  frequency: ScheduledReportFrequency,
  scheduledFor: number,
  timeZone: string
): { start: number; end: number } {
  if (!moment.tz.zone(timeZone) || !Number.isSafeInteger(scheduledFor) || scheduledFor < 0) {
    throw new Error('Invalid report period.');
  }
  const occurrence = moment.unix(scheduledFor).tz(timeZone);
  if (frequency === 'DAILY') return { start: occurrence.clone().startOf('day').unix(), end: scheduledFor };
  if (frequency === 'WEEKLY') {
    const end = occurrence.clone().startOf('isoWeek');
    return { start: end.clone().subtract(1, 'week').unix(), end: end.unix() - 1 };
  }
  if (frequency === 'MONTHLY') {
    const end = occurrence.clone().startOf('month');
    return { start: end.clone().subtract(1, 'month').unix(), end: end.unix() - 1 };
  }
  throw new Error('Invalid scheduled report frequency.');
}
