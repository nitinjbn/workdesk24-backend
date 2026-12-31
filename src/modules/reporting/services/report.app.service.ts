import attendanceReportRepository from '../repositories/attendance-app-report.repository';
import ordersReportRepository from '../repositories/orders-app-report.repository';
import visitsReportRepository from '../repositories/visits-app-report.repository';
import paymentsReportRepository from '../repositories/payments-app-report.repository';
import feedbacksReportRepository from '../repositories/feedbacks-app-report.repository';
import imagesReportRepository from '../repositories/images-app-report.repository';

import {
  AttendanceReportResponse,
  AttendanceReportPayload
} from '../types/report.types';
import { Attendance } from '../../../models/schemas';
import { getHostDateTimeSettings } from '../../../shared/utils/host-settings.util';
import { DateTimeFormatUtil, formatDateTimeFieldsBySettings } from '../../../shared/utils/date-time-format.util';
import { createConfiguredError } from '../../../shared/utils/error.util';
import { customerRepository } from '../../master/repositories/customer.repository';
import type { OrderAttributes, OrderProductAttributes } from '../../../types';

type AttendanceInstance = typeof Attendance.prototype;
type OrderDetails = OrderAttributes & {
  orderId: OrderAttributes['id'];
  orderProducts: OrderProductAttributes[];
};
export class ReportService {
  
  async getAttendanceReport(
    payload: { hostId: number; userId?: number; filter?: { fromDate: number; tillDate: number } } & AttendanceReportPayload,
  ): Promise<AttendanceReportResponse<AttendanceInstance>> {
    const { hostId, userId, filter } = payload;
    //const { page, limit } = payload; // Commented because pagination is mandatory for this report and if not provided, it will default to page 1 and limit 10 in the repository.

    const report = await attendanceReportRepository.getReport({
      hostId,
      filter,
      userId
    });

    const dateTimeSettings = await getHostDateTimeSettings(hostId);
    const plainData = report.data.map((item: any) => {
      const attendance = item && typeof item.toJSON === 'function'
        ? item.toJSON()
        : item;

      return {
        day: DateTimeFormatUtil.getDayFromUnix(attendance.attendanceTime, dateTimeSettings.timeZone),
        ...attendance,
      };
    });

    return {
      attendance: formatDateTimeFieldsBySettings(plainData, dateTimeSettings)
    };
  }


  async getOrdersReport(
    payload: { hostId: number; userId?: number; filter?: { orderTime?: { fromDate: number; tillDate: number }; customerId?: number } },
  ): Promise<any> {
    const { hostId, userId, filter } = payload;

    const report = await ordersReportRepository.getOrdersReport({
      hostId,
      filter,
      userId
    });

    const dateTimeSettings = await getHostDateTimeSettings(hostId);
    const plainData = report.data.map((item: any) => {
      const order = item && typeof item.toJSON === 'function'
        ? item.toJSON()
        : item;
      return {
        ...order,
        ...formatDateTimeFieldsBySettings(
          { createdAt: order.createdAt },
          { ...dateTimeSettings, dateTimeFormat: 'DD/MM/YYYY HH:mm' }
        ),
      };
    });

    return {
      orders: formatDateTimeFieldsBySettings(plainData, dateTimeSettings)
    };
  }
  
  async getOrderDetails(payload: { hostId: number; orderId: string }): Promise<OrderDetails> {
    const order = await ordersReportRepository.getOrderDetails(payload.hostId, payload.orderId);
    if (!order) {
      throw createConfiguredError('ORDER_NOT_FOUND', 'Order not found', 404, 'ORDER_NOT_FOUND');
    }

    const { products, ...details } = order.toJSON<
      OrderAttributes & { products: OrderProductAttributes[] }
    >();
    return { ...details, orderId: details.id, orderProducts: products };
  }

  async getVisitsReport(
    payload: { hostId: number; userId?: number; filter?: { checkInTime?: { fromDate: number; tillDate: number }; customerId?: number } },
  ): Promise<any> {
    const { hostId, userId, filter } = payload;

    const report = await visitsReportRepository.getVisitsReport({
      hostId,
      filter,
      userId
    });

    const dateTimeSettings = await getHostDateTimeSettings(hostId);
    const plainData = report.data.map((item: any) => {
      const visit = item && typeof item.toJSON === 'function'
        ? item.toJSON()
        : item;
      return visit;
    });

    return {
      visits: formatDateTimeFieldsBySettings(plainData, dateTimeSettings)
    };
  }

  async getPaymentsReport(
    payload: { hostId: number; userId?: number; filter?: { paymentCaptureTime?: { fromDate: number; tillDate: number }; customerId?: number } },
  ): Promise<any> {
    const { hostId, userId, filter } = payload;

    const report = await paymentsReportRepository.getPaymentsReport({
      hostId,
      filter,
      userId
    });

    const dateTimeSettings = await getHostDateTimeSettings(hostId);
    const plainData = report.data.map((item: any) => {
      const payment = item && typeof item.toJSON === 'function'
        ? item.toJSON()
        : item;
      return payment;
    });

    return {
      payments: formatDateTimeFieldsBySettings(plainData, dateTimeSettings)
    };
  }

  async getFeedbacksReport(
    payload: { hostId: number; userId?: number; filter?: { feedbackTime?: { fromDate: number; tillDate: number }; customerId?: number } },
  ): Promise<any> {
    const { hostId, userId, filter } = payload;

    const report = await feedbacksReportRepository.getFeedbacksReport({
      hostId,
      filter,
      userId
    });

    const dateTimeSettings = await getHostDateTimeSettings(hostId);
    const plainData = report.data.map((item: any) => {
      const feedback = item && typeof item.toJSON === 'function'
        ? item.toJSON()
        : item;
      return feedback;
    });

    return {
      feedbacks: formatDateTimeFieldsBySettings(plainData, dateTimeSettings)
    };
  }

  async getImagesReport(
    payload: { hostId: number; userId?: number; filter?: { capturedAt?: { fromDate: number; tillDate: number }; customerId?: number } },
  ): Promise<any> {
    const { hostId, userId, filter } = payload;

    const report = await imagesReportRepository.getImagesReport({
      hostId,
      filter,
      userId
    });

    const dateTimeSettings = await getHostDateTimeSettings(hostId);
    const plainData = report.data.map((item: any) => {
      const feedback = item && typeof item.toJSON === 'function'
        ? item.toJSON()
        : item;
      return feedback;
    });

    return {
      images: formatDateTimeFieldsBySettings(plainData, dateTimeSettings)
    };
  }

  async getCustomerDetails(
    payload: { hostId: number, customerId: number }
  ): Promise<any> {
    let { hostId, customerId } = payload;

    const customerDetails = await visitsReportRepository.getCustomerById({
      hostId,
      customerId
    });    
    if (!customerDetails || !Object(customerDetails.data) || Object.keys(customerDetails.data).length === 0) {
      throw createConfiguredError("CUSTOMER_NOT_FOUND", 'Customer not found.');
    }

    const dateTimeSettings = await getHostDateTimeSettings(hostId);
    const plainData = customerDetails?.data && typeof customerDetails.data.toJSON === 'function' 
      ? customerDetails.data.toJSON() 
      : customerDetails?.data;
    return {
      customer: formatDateTimeFieldsBySettings(plainData as any, dateTimeSettings),
    };
  }
}

export default new ReportService();