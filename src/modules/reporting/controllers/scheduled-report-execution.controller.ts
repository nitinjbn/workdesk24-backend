import { NextFunction, Response } from 'express';
import type { AuthRequest } from '../../../shared/types/auth.types';
import service from '../services/scheduled-report-execution.service';

type Handler = (hostId: number, input: Record<string, unknown>) => Promise<unknown>;

function handle(message: string, handler: Handler) {
  return async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = await handler(Number(req.user?.hostId), req.body ?? {});
      res.json({ success: true, message, data });
    } catch (error) {
      next(error);
    }
  };
}

export default {
  list: handle('Report executions retrieved.', (hostId, input) => service.list(hostId, input)),
  get: handle('Report execution retrieved.', (hostId, input) => service.get(hostId, input)),
  retry: handle('Report execution queued for retry.', (hostId, input) => service.retry(hostId, input)),
};
