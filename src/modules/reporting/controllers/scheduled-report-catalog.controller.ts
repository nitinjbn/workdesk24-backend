import { NextFunction, Response } from 'express';
import type { AuthRequest } from '../../../shared/types/auth.types';
import service from '../services/scheduled-report-catalog.service';

type Handler = (body: Record<string, unknown>) => Promise<unknown>;

function handle(message: string, handler: Handler) {
  return async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = await handler(req.body ?? {});
      res.json({ success: true, message, data });
    } catch (error) {
      next(error);
    }
  };
}

export default {
  list: handle('Report types retrieved.', () => service.list(false)),
  listEnabled: handle('Report types retrieved.', () => service.list(true)),
  save: handle('Report type saved.', (body) => service.save(body)),
  settings: handle('Report settings retrieved.', () => service.settings()),
  saveSettings: handle('Report settings saved.', (body) => service.savePlatformHost(body)),
};
