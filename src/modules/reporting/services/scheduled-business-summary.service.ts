import moment from 'moment-timezone';
import { createConfiguredError } from '../../../shared/utils/error.util';
import repository, { ScheduledBusinessSummaryRepository } from '../repositories/scheduled-business-summary.repository';

export interface ScheduledBusinessSummaryInput {
  hostId: number;
  reportPeriodStart: number;
  reportPeriodEnd: number;
  timeZone: string;
}

function count(value: number | string): string {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error('Invalid stored scheduled report count.');
  return String(parsed);
}

function amount(value: number | string): string {
  const text = String(value);
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(text)) throw new Error('Invalid stored scheduled report amount.');
  const [whole, fraction = ''] = text.split('.');
  return `${whole}.${fraction.padEnd(2, '0')}`;
}

export class ScheduledBusinessSummaryService {
  constructor(private readonly repo: ScheduledBusinessSummaryRepository = repository) {}

  async generate(input: ScheduledBusinessSummaryInput) {
    const { hostId, reportPeriodStart, reportPeriodEnd, timeZone } = input;
    if (!Number.isSafeInteger(hostId) || hostId < 1 ||
        !Number.isSafeInteger(reportPeriodStart) || reportPeriodStart < 0 ||
        !Number.isSafeInteger(reportPeriodEnd) || reportPeriodEnd < reportPeriodStart ||
        typeof timeZone !== 'string' || !moment.tz.zone(timeZone)) {
      throw createConfiguredError('SCHEDULED_REPORT_ERROR', 'Invalid scheduled report period or host.', 400, 'SCHEDULED_REPORT_ERROR');
    }
    const result = await this.repo.get(hostId, reportPeriodStart, reportPeriodEnd);
    if (typeof result.companyName !== 'string' || !result.companyName.trim()) throw new Error('Report host has no company name.');
    const start = moment.unix(reportPeriodStart).tz(timeZone);
    const end = moment.unix(reportPeriodEnd).tz(timeZone);
    const date = start.isSame(end, 'day') ? start.format('DD MMM YYYY') : `${start.format('DD MMM YYYY')} - ${end.format('DD MMM YYYY')}`;
    const parameters = {
      company_name: result.companyName.trim(),
      report_date: date,
      employees_present: count(result.employeesPresent),
      visits_completed: count(result.visitsCompleted),
      new_customers: count(result.newCustomers),
      orders_taken: count(result.ordersTaken),
      order_amount: amount(result.orderAmount),
    };
    const messageText = [
      `Hi ${parameters.company_name},`,
      `Business report for ${parameters.report_date}:`,
      `Employees present: ${parameters.employees_present}`,
      `Visits completed: ${parameters.visits_completed}`,
      `New customers: ${parameters.new_customers}`,
      `Orders taken: ${parameters.orders_taken}`,
      `Total order amount: ${parameters.order_amount}`,
    ].join('\n');
    return { parameters, messageText };
  }
}

export default new ScheduledBusinessSummaryService();
