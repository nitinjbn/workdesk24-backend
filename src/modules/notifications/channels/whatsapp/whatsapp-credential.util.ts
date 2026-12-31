import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const ENCODING = 'base64';

function readKey(): Buffer {
  const value = process.env.WHATSAPP_ENCRYPTION_KEY;
  if (!value || !/^[A-Za-z0-9+/]{43}=$/.test(value)) {
    throw new Error('WHATSAPP_ENCRYPTION_KEY must be a base64-encoded 32-byte key.');
  }
  const key = Buffer.from(value, ENCODING);
  if (key.length !== KEY_BYTES || key.toString(ENCODING) !== value) {
    throw new Error('WHATSAPP_ENCRYPTION_KEY must be a base64-encoded 32-byte key.');
  }
  return key;
}

export function validateWhatsAppEncryptionKey(): void {
  readKey();
}

function associatedData(hostId: number): Buffer {
  if (!Number.isSafeInteger(hostId) || hostId <= 0) {
    throw new Error('A valid host ID is required for WhatsApp credentials.');
  }
  return Buffer.from(`workdesk24:whatsapp:${hostId}`, 'utf8');
}

export function encryptWhatsAppToken(hostId: number, token: string): string {
  if (typeof token !== 'string' || token.trim() === '') {
    throw new Error('A WhatsApp access token is required.');
  }
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', readKey(), iv);
  cipher.setAAD(associatedData(hostId));
  const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return ['v1', iv.toString(ENCODING), cipher.getAuthTag().toString(ENCODING), ciphertext.toString(ENCODING)].join('.');
}

export function decryptWhatsAppToken(hostId: number, stored: string): string {
  const parts = stored.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Invalid encrypted WhatsApp credential.');
  }
  const iv = Buffer.from(parts[1], ENCODING);
  const tag = Buffer.from(parts[2], ENCODING);
  const ciphertext = Buffer.from(parts[3], ENCODING);
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES || ciphertext.length === 0) {
    throw new Error('Invalid encrypted WhatsApp credential.');
  }
  const decipher = createDecipheriv('aes-256-gcm', readKey(), iv);
  decipher.setAAD(associatedData(hostId));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}
