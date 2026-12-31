import { NextFunction, Response } from 'express';
import type { AuthRequest } from '../../../shared/types/auth.types';
import service from '../services/scheduled-report-schedule.service';

type Handler = (hostId: number, actorId: number, body: Record<string, unknown>) => Promise<unknown>;

function handle(message: string, handler: Handler) {
  return async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = await handler(Number(req.user?.hostId), Number(req.user?.id), req.body ?? {});
      res.json({ success: true, message, data });
    } catch (error) {
      next(error);
    }
  };
}

export default {
  save: handle('Report schedule saved.', (hostId, actorId, input) => service.save(hostId, actorId, input)),
  list: handle('Report schedules retrieved.', (hostId, _actorId, input) => service.list(hostId, input)),
  get: handle('Report schedule retrieved.', (hostId, _actorId, input) => service.get(hostId, input)),
  status: handle('Report schedule status updated.', (hostId, _actorId, input) => service.updateStatus(hostId, input)),
  remove: handle('Report schedule deleted.', (hostId, _actorId, input) => service.remove(hostId, input)),
  saveRecipient: handle('Report recipient saved.', (hostId, _actorId, input) => service.saveRecipient(hostId, input)),
  recipientStatus: handle('Report recipient status updated.', (hostId, _actorId, input) => service.updateRecipient(hostId, input, false)),
  removeRecipient: handle('Report recipient deleted.', (hostId, _actorId, input) => service.updateRecipient(hostId, input, true)),
};
