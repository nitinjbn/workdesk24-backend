import { timingSafeEqual } from 'node:crypto';
import express, { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { verifyWhatsAppSignature } from './whatsapp-webhook.util';
import service from './whatsapp-webhook.service';
import { logger } from '../../../../config/database';

const router = Router();
const limiter = rateLimit({ windowMs: 60_000, max: 3000, standardHeaders: true, legacyHeaders: false });

function enabled(): boolean {
  return process.env.WHATSAPP_ENABLED === 'true';
}

router.get('/', limiter, (req, res) => {
  if (!enabled()) { res.sendStatus(503); return; }
  const expected = process.env.META_WEBHOOK_VERIFY_TOKEN;
  if (!expected) { res.sendStatus(503); return; }
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];
  if (req.query['hub.mode'] !== 'subscribe' || typeof token !== 'string' || typeof challenge !== 'string') {
    res.sendStatus(403); return;
  }
  const actualBytes = Buffer.from(token);
  const expectedBytes = Buffer.from(expected);
  if (actualBytes.length !== expectedBytes.length || !timingSafeEqual(actualBytes, expectedBytes)) {
    res.sendStatus(403); return;
  }
  res.status(200).type('text/plain').send(challenge);
});

router.post('/', limiter, express.raw({ type: 'application/json', limit: '1mb' }), async (req, res) => {
  if (!enabled() || !process.env.META_APP_SECRET) { res.sendStatus(503); return; }
  if (!Buffer.isBuffer(req.body)) { res.sendStatus(415); return; }
  if (!verifyWhatsAppSignature(req.body, req.get('x-hub-signature-256'), process.env.META_APP_SECRET)) {
    res.sendStatus(401); return;
  }
  let payload: unknown;
  try { payload = JSON.parse(req.body.toString('utf8')); } catch { res.sendStatus(400); return; }
  try {
    await service.accept(payload);
    res.sendStatus(200);
  } catch (error) {
    logger.error('WhatsApp webhook could not be accepted.', { errorType: error instanceof Error ? error.name : 'UnknownError' });
    res.sendStatus(503);
  }
});

export default router;
