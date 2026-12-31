import { createHmac, timingSafeEqual } from 'node:crypto';

export type WhatsAppStatus = 'PENDING' | 'PROCESSING' | 'SENT' | 'DELIVERED' | 'READ' | 'FAILED';

export function verifyWhatsAppSignature(rawBody: Buffer, signature: string | undefined, appSecret: string): boolean {
  if (!appSecret) throw new Error('META_APP_SECRET is required for WhatsApp webhooks.');
  if (!signature || !/^sha256=[0-9a-f]{64}$/i.test(signature)) return false;
  const expected = createHmac('sha256', appSecret).update(rawBody).digest();
  const received = Buffer.from(signature.slice(7), 'hex');
  return received.length === expected.length && timingSafeEqual(received, expected);
}

export function advanceWhatsAppStatus(current: WhatsAppStatus, incoming: WhatsAppStatus): WhatsAppStatus {
  const rank: Record<Exclude<WhatsAppStatus, 'FAILED'>, number> = {
    PENDING: 0,
    PROCESSING: 1,
    SENT: 2,
    DELIVERED: 3,
    READ: 4,
  };
  if (current === incoming) return current;
  if (incoming === 'FAILED') return current === 'DELIVERED' || current === 'READ' ? current : 'FAILED';
  if (current === 'FAILED') return incoming === 'DELIVERED' || incoming === 'READ' ? incoming : current;
  return rank[incoming] > rank[current] ? incoming : current;
}
