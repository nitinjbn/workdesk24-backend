import type { GeoJSONPolygon } from '../../../shared/types/geojson.types';

export interface ApplicableBeatPlanRow {
  beatPlanId: number | string;
  beatPlanName: string;
  assignedUserId: number | string;
  selectionType: 'CUSTOMER' | 'AREA';
  timeZone: string;
  scheduleId: number | string;
  recurrenceType: 'WEEKLY' | 'INTERVAL';
  dayOfWeek: number | string | null;
  intervalDays: number | string | null;
  startDate: number | string;
  endDate: number | string | null;
  scheduledTime: string | null;
}

export interface ScheduleMembershipRow {
  scheduleId: number | string;
  customerId: number | string;
  areaId: number | string;
}

export interface ScheduleAreaMembershipRow {
  scheduleId: number | string;
  areaId: number | string;
  areaName: string;
}

export interface CustomerRow {
  id: number | string;
  customerName: string;
  customerCode: string | null;
  contactPerson: string | null;
  mobile: string | null;
  alternateMobile: string | null;
  email: string | null;
  addressLine1: string | null;
  addressLine2: string | null;
  city: string | null;
  stateName: string | null;
  postalCode: string | null;
  countryName: string | null;
  areaId: number | string | null;
  latitude: number | string | null;
  longitude: number | string | null;
}

export interface AreaPolygonRow {
  id: number | string;
  areaId: number | string;
  coordinates: GeoJSONPolygon | string;
  sequence: number | string;
}

export interface AreaRadiusRow {
  id: number | string;
  latitude: number | string | null;
  longitude: number | string | null;
  radiusMeters: number | string | null;
}

export interface LastOrderRow {
  customerId: number | string;
  orderId: number | string;
  orderNumber: string | null;
  orderTime: number | string;
  totalAmount: number | string;
  userId: number | string;
  userName: string | null;
}

export interface LastVisitRow {
  customerId: number | string;
  visitId: number | string;
  checkInTime: number | string;
  remarks: string | null;
  status: string | null;
  userId: number | string;
  userName: string | null;
}

export interface CustomerVisitStatusRow {
  customerId: number | string;
  visitId: number | string;
  checkInTime: number | string;
  checkOutTime: number | string | null;
  beatPlanId: number | string | null;
}

export interface VisitFeedbackRow {
  visitId: number | string;
  id: number | string;
  remarks: string | null;
  mediaUrl: string | null;
}

