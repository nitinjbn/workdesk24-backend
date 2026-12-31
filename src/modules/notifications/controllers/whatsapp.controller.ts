import { NextFunction, Response } from 'express';
import type { AuthRequest } from '../../../shared/types/auth.types';
import service from '../channels/whatsapp/whatsapp.service';
import { WhatsAppMetaError } from '../channels/whatsapp/whatsapp-meta.client';
import { createConfiguredError } from '../../../shared/utils/error.util';

type Handler = (hostId: number, body: Record<string, unknown>) => Promise<unknown>;

export class WhatsAppController {
  private handle(message: string, handler: Handler) {
    return async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
      try {
        const hostId = Number(req.user?.hostId);
        const data = await handler(hostId, req.body ?? {});
        res.json({ success: true, message, data });
      } catch (error) {
        if (error instanceof WhatsAppMetaError) {
          next(createConfiguredError('WHATSAPP_META_ERROR', 'WhatsApp provider request failed.', 502, 'WHATSAPP_META_ERROR'));
        } else {
          next(error);
        }
      }
    };
  }

  readonly saveConfiguration = this.handle('WhatsApp configuration saved.', (hostId, body) => service.saveConfiguration(hostId, body));
  readonly getConfiguration = this.handle('WhatsApp configuration retrieved.', (hostId) => service.configuration(hostId));
  readonly testConfiguration = this.handle('WhatsApp configuration verified.', (hostId) => service.testConfiguration(hostId));
  readonly disconnectConfiguration = this.handle('WhatsApp configuration disconnected.', (hostId) => service.disconnect(hostId));
  readonly syncTemplates = this.handle('WhatsApp templates synchronized.', (hostId) => service.syncTemplates(hostId));
  readonly listTemplates = this.handle('WhatsApp templates retrieved.', (hostId, body) => service.listTemplates(hostId, body));
  readonly getTemplate = this.handle('WhatsApp template retrieved.', (hostId, body) => service.getTemplate(hostId, body.templateId));
  readonly updateTemplate = this.handle('WhatsApp template updated.', (hostId, body) => service.updateTemplate(hostId, body));
  readonly listMessages = this.handle('WhatsApp messages retrieved.', (hostId, body) => service.listMessages(hostId, body));
  readonly getMessage = this.handle('WhatsApp message retrieved.', (hostId, body) => service.getMessage(hostId, body.transactionId));

  readonly sendMessage = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = await service.sendTemplateMessage(Number(req.user?.hostId), req.body ?? {});
      if (data.status !== 'SENT') {
        res.status(502).json({ success: false, message: 'Message was not confirmed; inspect the transaction before retrying.', data });
        return;
      }
      res.json({ success: true, message: 'Message accepted by Meta.', data });
    } catch (error) { next(error); }
  };

  readonly retryMessage = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = await service.retryMessage(Number(req.user?.hostId), req.body?.transactionId);
      if (data.status !== 'SENT') {
        res.status(502).json({ success: false, message: 'Message was not confirmed; inspect the transaction before retrying.', data });
        return;
      }
      res.json({ success: true, message: 'Message accepted by Meta.', data });
    } catch (error) { next(error); }
  };
}

export default new WhatsAppController();
