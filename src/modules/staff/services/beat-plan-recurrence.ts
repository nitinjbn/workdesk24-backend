import moment from 'moment-timezone';
import type { BeatRecurrenceType } from '../../../models/schemas/BeatPlanSchedule';

export interface RecurrenceRevision {
  id: number;
  effectiveDate: number;
  recurrenceType: BeatRecurrenceType;
  dayOfWeek?: number | null;
  intervalDays?: number | null;
  endDate?: number | null;
  scheduledTime?: string | null;
}

function localDay(timestamp: number, timeZone: string): moment.Moment {
  if (!moment.tz.zone(timeZone)) throw new Error(`Invalid Beat Plan timezone: ${timeZone}`);
  return moment.tz(timestamp * 1000, timeZone).startOf('day');
}

export function rollingBeatDays(now: number, timeZone: string, generationNotBefore?: number | null): number[] {
  const today = localDay(now, timeZone);
  const result: number[] = [];
  for (let offset = 0; offset < 30; offset += 1) {
    const day = today.clone().add(offset, 'days').startOf('day').unix();
    if (generationNotBefore == null || day >= Number(generationNotBefore)) result.push(day);
  }
  return result;
}

export function beatRevisionForDay(revisions: readonly RecurrenceRevision[], day: number): RecurrenceRevision | null {
  return revisions.reduce<RecurrenceRevision | null>((latest, revision) => {
    if (Number(revision.effectiveDate) > day) return latest;
    if (!latest || Number(revision.effectiveDate) > Number(latest.effectiveDate) ||
      (Number(revision.effectiveDate) === Number(latest.effectiveDate) && Number(revision.id) > Number(latest.id))) {
      return revision;
    }
    return latest;
  }, null);
}

export function isBeatCycle(
  day: number,
  startDate: number,
  timeZone: string,
  revision: RecurrenceRevision
): boolean {
  const localDate = localDay(day, timeZone);
  const anchor = localDay(startDate, timeZone);
  if (localDate.isBefore(anchor, 'day') ||
      (revision.endDate != null && localDate.isAfter(localDay(Number(revision.endDate), timeZone), 'day'))) {
    return false;
  }
  if (revision.recurrenceType === 'WEEKLY') {
    if (!Number.isInteger(revision.dayOfWeek) || Number(revision.dayOfWeek) < 1 || Number(revision.dayOfWeek) > 7 ||
        revision.intervalDays != null) throw new Error('Invalid weekly Beat Plan revision');
    return localDate.isoWeekday() === Number(revision.dayOfWeek);
  }
  if (revision.recurrenceType === 'INTERVAL') {
    const interval = Number(revision.intervalDays);
    if (!Number.isSafeInteger(interval) || interval <= 0 || revision.dayOfWeek != null) {
      throw new Error('Invalid interval Beat Plan revision');
    }
    return localDate.diff(anchor, 'days') % interval === 0;
  }
  throw new Error('Invalid Beat Plan recurrence type');
}

export function beatVisitIsEligible(
  scheduledDate: number,
  scheduledTime: string | null | undefined,
  timeZone: string,
  now: number
): boolean {
  const day = localDay(scheduledDate, timeZone);
  if (scheduledTime == null) return now < day.clone().add(1, 'day').startOf('day').unix();
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(scheduledTime)) throw new Error('Invalid Beat Plan scheduled time');
  const deadline = moment.tz(`${day.format('YYYY-MM-DD')} ${scheduledTime}`, 'YYYY-MM-DD HH:mm', true, timeZone);
  if (!deadline.isValid() || deadline.format('HH:mm') !== scheduledTime) {
    throw new Error('Beat Plan scheduled time does not exist in its timezone');
  }
  return now <= deadline.unix();
}
