import { FindAndCountOptions, Includeable, Op } from 'sequelize';
import db, { Payment, OrderProduct } from '../../../models';
import {
  AttendanceReportFilter,
  CommonReportSortBy,
  ReportResponse,
  ReportSortDirection,
  GetPaymentsReportPayload,
} from '../types/report.types';
import baseReportHelper from '../helpers/base-report.helper';
import { applyUserAccessScope, type UserAccessScope } from '../../../shared/utils/user-access-scope.util';
import {
  buildCommonReportOrder,
  buildDynamicModelFilters,
  buildUserInclude,
  buildUserScopedWhere,
  extractUserFilter,
} from './user-scoped-report.helper';

export class PaymentsReportRepository {
  async getPaymentsReport(params: GetPaymentsReportPayload & { userAccess?: UserAccessScope; teamAccess?: UserAccessScope }): Promise<ReportResponse<any>> {
    const { page, limit, filter, hostId, sortBy, sortOrder, download, userAccess, teamAccess } = params;
    const { offset } = baseReportHelper.normalizePagination({ page, limit });

    let paymentWhere: Record<string, any> = { hostId, isDeleted: 0 };
    let visitWhere: Record<string, any> = { isDeleted: 0 };
    if (filter) {
      if (filter.userId) {
        paymentWhere.userId = filter.userId;
      }
      if (teamAccess) paymentWhere = applyUserAccessScope(paymentWhere, teamAccess, 'userId');
      if (filter.customerId) {
        visitWhere.customerId = filter.customerId;
      }
      if (filter.customerName?.trim()) {
        visitWhere.customerName = { [Op.like]: `%${filter.customerName?.trim()}%` };
      }
      if (filter.paymentCaptureTime) {
        paymentWhere.paymentCaptureTime = {
          [Op.gte]: filter.paymentCaptureTime?.from,
          [Op.lte]: filter.paymentCaptureTime?.to,
        };
      }
      if (filter.visitId) {
        paymentWhere.visitId = filter.visitId;
      }
    }

    const query: FindAndCountOptions<any> = {
      attributes: [
        ['id', 'visitId'],
        'userId',
        'customerId',
        'customerName',
        'customerCode',
        'contactPerson',
        'customerPhone',
        'customerEmail',
        'checkInTime',
        'checkInAddress',
        'checkOutTime',
        'checkOutAddress',
        [db.Sequelize.col('visitSummary.paymentAmount'), 'totalPaymentAmount'],
        [db.Sequelize.col('user.name'), 'employeeName'],
        [db.Sequelize.col('user.employeeCode'), 'employeeCode'],
      ],
      where: userAccess && userAccess.allowedUserIds !== null
        ? applyUserAccessScope({ ...visitWhere, hostId }, userAccess, 'userId') : visitWhere,
      include: [
        {
          model: db.VisitSummary,
          as: 'visitSummary',
          attributes: [],
          required: true,
          where: userAccess && userAccess.allowedUserIds !== null ? applyUserAccessScope({
            hostId, isDeleted: 0,
          }, userAccess, 'userId') : {
            isDeleted: 0,
          },
        },
        {
          model: db.User,
          as: 'user',
          attributes: [],
          required: true, // isDeleted check is not added to show report even if the user is not available any more but report exists
        },
        {
          model: db.Payment,
          as: 'payments',
          attributes: [
            ['id', 'paymentId'],
            'amount',
            'paymentMode',
            'paymentDate',
            'remarks',
            'chequeNumber',
            'transactionId',
            'paymentProofImageUrl',
            'paymentCaptureTime',
            'address',
          ],
          required: true,
          where: userAccess ? applyUserAccessScope(paymentWhere, userAccess, 'userId') : paymentWhere,
        },
      ],
      order: [sortBy && sortOrder ? [sortBy, sortOrder] : ['checkInTime', 'DESC']],
      distinct: true,
      logging: console.log, // Enable logging for debugging
    };

    if (page && limit && !download) {
      query.limit = limit;
      query.offset = offset;

      const { rows, count } = await db.Visit.findAndCountAll(query);

      return {
        data: rows,
        pagination: baseReportHelper.buildPagination(count, page, limit),
      };
    } else {
      const rows = await db.Visit.findAll(query);
      return {
        data: rows,
      };
    }
  }
}

export default new PaymentsReportRepository();
