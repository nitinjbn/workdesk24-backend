import type { ScheduledReportTiming } from '../utils/scheduled-report-time.util';

export interface ScheduledReportRecipientInput {
  id?: number;
  recipientUserId: number | null;
  recipientName: string | null;
  recipientPhone: string;
  isEnabled: boolean;
}

export interface ScheduledReportScheduleInput extends ScheduledReportTiming {
  id?: number;
  reportType: string;
  reportFilters: Record<string, never>;
  isEnabled: boolean;
  nextRunAt: number;
  recipients?: ScheduledReportRecipientInput[];
}

export interface ScheduledReportListFilters {
  reportType?: string;
  frequency?: string;
  isEnabled?: boolean;
  page: number;
  limit: number;
  sort: 'ASC' | 'DESC';
}
