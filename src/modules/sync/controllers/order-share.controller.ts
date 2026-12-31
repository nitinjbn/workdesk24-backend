import { NextFunction, Response } from 'express';
import { z } from 'zod';
import type { AuthRequest } from '../../../shared/types/auth.types';
import { createConfiguredError } from '../../../shared/utils/error.util';
import { resolveUserAccessScope } from '../../../shared/utils/user-access-scope.util';
import orderShareService from '../services/order-share.service';

const shareSchema = z.object({
  orderId: z.union([
    z.number().int().positive(),
    z.string().regex(/^[1-9][0-9]{0,18}$/).transform(Number),
  ]).refine((value) => value <= Number.MAX_SAFE_INTEGER),
  format: z.enum(['TEXT', 'PDF']).optional().default('TEXT'),
});

export class OrderShareController {
  async share(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    await this.shareOrder(req, res, next, false);
  }

  async shareAdmin(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    await this.shareOrder(req, res, next, true);
  }

  private async shareOrder(req: AuthRequest, res: Response, next: NextFunction, admin: boolean): Promise<void> {
    try {
      const hostId = Number(req.user?.hostId);
      const userId = Number(req.user?.id);
      if (!Number.isInteger(hostId) || hostId <= 0 || !Number.isInteger(userId) || userId <= 0) {
        throw createConfiguredError('AUTH_REQUIRED', 'Authentication required', 401, 'AUTH_REQUIRED');
      }

      const result = shareSchema.safeParse(req.body);
      if (!result.success) {
        throw createConfiguredError(
          'INVALID_ORDER_SHARE_REQUEST',
          'Invalid order share request',
          400,
          'INVALID_ORDER_SHARE_REQUEST'
        );
      }

      const share = await orderShareService.generate({
        hostId,
        userId,
        orderId: result.data.orderId,
        format: result.data.format,
        ...(admin ? { userAccess: resolveUserAccessScope(req.context) } : {}),
      });

      if (share.format === 'PDF') {
        res.status(200);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${share.fileName}"`);
        res.send(share.pdf);
        return;
      }

      res.status(200).json({
        success: true,
        message: 'Order share message generated successfully',
        data: {
          orderId: share.orderId,
          format: 'TEXT',
          shareText: share.shareText,
        },
      });
    } catch (error) {
      next(error);
    }
  }
}

export default new OrderShareController();
