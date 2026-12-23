export interface VisitDashboardFilters {
  startDate: string | null;
  endDate: string | null;
  teamId: number | null;
  userId: number | null;
  customerId: number | null;
}

export interface VisitDashboardScope {
  hostId: number;
  startUnix: number | null;
  endUnix: number | null;
  today: number;
  nowTime: string;
  teamId: number | null;
  userId: number | null;
  customerId: number | null;
  allowedUserIds: number[] | null;
  beatZones?: Array<{
    timeZone: string;
    startUnix: number | null;
    endUnix: number | null;
    today: number;
    nowTime: string;
    includeEqual: boolean;
  }>;
}

export interface VisitDashboardCounts {
  planned: number;
  cancelled: number;
  completed: number;
  inProgress: number;
  pending: number;
  overdue: number;
  upcoming: number;
}

export interface VisitDashboardEmployee extends VisitDashboardCounts {
  userId: number;
  employeeName: string | null;
  profileImage: string | null;
  completionPercentage: number;
}

export interface VisitDashboardResponse {
  overallStats: VisitDashboardCounts & {
    dateRange: { startDate: string; endDate: string };
    completionPercentage: number;
  };
  todayPerformance: {
    date: string;
    planned: number;
    cancelled: number;
    completed: number;
    inProgress: number;
    pending: number;
    completionPercentage: number;
  };
  employeeSummary: { total: number; items: VisitDashboardEmployee[] };
}

export interface VisitDashboardAggregate {
  userId: number | string;
  employeeName: string | null;
  profileImage: string | null;
  planned: number | string;
  cancelled: number | string;
  completed: number | string;
  inProgress: number | string;
  pending: number | string;
  overdue: number | string;
  upcoming: number | string;
  todayPlanned: number | string;
  todayCancelled: number | string;
  todayCompleted: number | string;
  todayInProgress: number | string;
  todayPending: number | string;
}
