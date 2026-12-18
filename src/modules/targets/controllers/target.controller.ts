import { NextFunction, Response } from 'express';
import type { AuthRequest } from '../../../shared/types/auth.types';
import targetService from '../services/target.service';

export class TargetController {
  async delete(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const data = await targetService.delete({
        hostId: Number(req.user?.hostId),
        id: Number(req.user?.id),
      }, req.body ?? {});
      res.json({ success: true, message: 'Target deleted successfully', data });
    } catch (error) {
      next(error);
    }
  }

  async detail(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const data = await targetService.detail({
        hostId: Number(req.user?.hostId),
        id: Number(req.user?.id),
      }, req.body ?? {});
      res.json({ success: true, message: 'Target retrieved successfully', data });
    } catch (error) {
      next(error);
    }
  }

  async list(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const data = await targetService.list({
        hostId: Number(req.user?.hostId),
        id: Number(req.user?.id),
      }, req.body ?? {});
      res.json({ success: true, message: 'Targets retrieved successfully', data });
    } catch (error) {
      next(error);
    }
  }

  async create(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const data = await targetService.create({
        hostId: Number(req.user?.hostId),
        id: Number(req.user?.id),
      }, req.body);
      res.status(201).json({ success: true, message: 'Target created successfully', data });
    } catch (error) {
      next(error);
    }
  }
}

export default new TargetController();
