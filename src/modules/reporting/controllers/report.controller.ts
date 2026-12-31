import { Response, NextFunction } from 'express';
import reportService from '../services/report.service';
import { ApiResponse } from '../../../shared/types/base.types';
import { AuthRequest } from '../../../shared/types/auth.types';
import { resolveUserAccessScope } from '../../../shared/utils/user-access-scope.util';
import {
  AdminGpsHistoryJourneyPayload,
  AdminGpsHistoryPayload,
  AttendanceReportPayload,
  GpsHistoryReportPayload,
  EmployeePerformanceReportPayload,
  ReportScope,
} from '../types/report.types';

export class ReportController {
  private adminScope(req: AuthRequest): ReportScope {
    return { hostId: req.user!.hostId, userAccess: resolveUserAccessScope(req.context) };
  }

  async getAdminGpsHistoryJourney(
    req: AuthRequest,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const result = await reportService.getAdminGpsHistoryJourneyReport(
        req.body as AdminGpsHistoryJourneyPayload,
        this.adminScope(req)
      );

      res.json({
        success: true,
        message: 'Route fetched successfully',
        data: result,
      } as ApiResponse);
    } catch (error) {
      next(error);
    }
  }

  async getAdminGpsHistory(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const result = await reportService.getAdminGpsHistoryReport(
        req.body as AdminGpsHistoryPayload,
        this.adminScope(req)
      );

      res.json({
        success: true,
        message: 'GPS history fetched successfully',
        data: result,
      } as ApiResponse);
    } catch (error) {
      next(error);
    }
  }

  async getAppGpsHistory(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    await this.executeUserScopedReport(
      req,
      res,
      next,
      (payload, scope) =>
        reportService.getGpsHistoryReport(payload as GpsHistoryReportPayload, scope),
      'GPS history report retrieved successfully',
      true
    );
  }

  async getAdminAttendance(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    await this.executeUserScopedReport(
      req,
      res,
      next,
      (payload, scope) =>
        reportService.getAttendanceReport(payload as AttendanceReportPayload, scope),
      'Attendance report retrieved successfully'
    );
  }

  async getAppAttendance(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    await this.executeUserScopedReport(
      req,
      res,
      next,
      (payload, scope) =>
        reportService.getAttendanceReport(payload as AttendanceReportPayload, scope),
      'Attendance report retrieved successfully',
      true
    );
  }

  private async executeUserScopedReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction,
    handler: (
      payload: Record<string, unknown>,
      scope: ReportScope
    ) => Promise<unknown>,
    successMessage: string,
    restrictToSelf = false
  ): Promise<void> {
    try {
      const result = await handler(req.body as Record<string, unknown>, {
        hostId: req.user!.hostId,
        requestUserId: restrictToSelf ? req.user!.id : undefined,
        ...(restrictToSelf ? {} : { userAccess: resolveUserAccessScope(req.context) }),
      });

      res.json({
        success: true,
        message: successMessage,
        data: result,
      } as ApiResponse);
    } catch (error) {
      next(error);
    }
  }

  async getVisits(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const payload = req.body;
      const result = await reportService.getVisitsReport(payload, this.adminScope(req));

      res.json({
        success: true,
        message: 'Visits report retrieved successfully',
        data: result,
      } as ApiResponse);
    } catch (error) {
      next(error);
    }
  }

  async getOrders(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const payload = req.body;
      const result = await reportService.getOrdersReport(payload, this.adminScope(req));

      res.json({
        success: true,
        message: 'Orders report retrieved successfully',
        data: result,
      } as ApiResponse);
    } catch (error) {
      next(error);
    }
  }

  async getPayments(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const payload = req.body;
      const result = await reportService.getPaymentsReport(payload, this.adminScope(req));

      res.json({
        success: true,
        message: 'Payments report retrieved successfully',
        data: result,
      } as ApiResponse);
    } catch (error) {
      next(error);
    }
  }

  async getFeedbacks(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const payload = req.body;
      const result = await reportService.getFeedbacksReport(payload, this.adminScope(req));

      res.json({
        success: true,
        message: 'Feedbacks report retrieved successfully',
        data: result,
      } as ApiResponse);
    } catch (error) {
      next(error);
    }
  }

  async getImages(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const payload = req.body;
      const result = await reportService.getImagesReport(payload, this.adminScope(req));

      res.json({
        success: true,
        message: 'Images report retrieved successfully',
        data: result,
      } as ApiResponse);
    } catch (error) {
      next(error);
    }
  }

  async getAllActivities(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const payload = req.body;
      const result = await reportService.getAllActivitiesReport(payload, this.adminScope(req));
      res.json({
        success: true,
        message: 'All activities report retrieved successfully',
        data: result,
      } as ApiResponse);
    } catch (error) {
      next(error);
    }
  }

  async getLastLocations(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const payload = req.body;
      const result = await reportService.getLastLocationsReport(payload, this.adminScope(req));
      res.json({
        success: true,
        message: 'Last locations report retrieved successfully',
        data: result,
      } as ApiResponse);
    } catch (error) {
      next(error);
    }
  }
  async getActivityTrend(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const payload = req.body;
      const result = await reportService.getActivityTrendReport(payload, this.adminScope(req));
      res.json({
        success: true,
        message: 'Activity trend report retrieved successfully',
        data: result,
      } as ApiResponse);
    } catch (error) {
      next(error);
    }
  }

  async getMonthlyAttendance(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const payload = req.body;
      const result = await reportService.getMonthlyAttendanceReport(payload, this.adminScope(req));
      res.json({
        success: true,
        message: 'Monthly attendance report retrieved successfully',
        data: result,
      } as ApiResponse);
    } catch (error) {
      next(error);
    }
  }

  async getEmployeePerformance(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const payload = req.body as EmployeePerformanceReportPayload;
      const result = await reportService.getEmployeePerformanceReport(payload, this.adminScope(req));

      res.json({
        success: true,
        message: 'Employee performance report retrieved successfully',
        data: result,
      } as ApiResponse);
    } catch (error) {
      next(error);
    }
  }
}

export default new ReportController();
