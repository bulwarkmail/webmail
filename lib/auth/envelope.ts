import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { getSessionSecret } from '@/lib/auth/session-secret';

/**
 * The AES-256-GCM envelope behind everything the server seals with the
 * SESSION_SECRET-derived key: session cookies and payload tokens
 * (lib/auth/crypto.ts), admin tokens (lib/admin/session.ts) and the synced
 * settings files (lib/settings-sync.ts). Laid out as `iv ‖ tag ‖ ciphertext`;
 * values sealed in that layout stay readable across upgrades, so it must not
 * change. Associated data keeps the uses apart: a value sealed with one `aad`
 * does not open with another.
 */
const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const TAG_LENGTH = 16;

/** Shorter than this holds no ciphertext at all. */
export const ENVELOPE_MIN_LENGTH = IV_LENGTH + TAG_LENGTH;

const MIN_SECRET_LENGTH = 32;

/**
 * The key derived from SESSION_SECRET. Throws when none is configured or it
 * is too short: callers derive it first, so a configuration error surfaces
 * as itself and not as a value that doesn't open.
 */
export function sessionKey(): Buffer {
  const secret = getSessionSecret();
  if (!secret) throw new Error('SESSION_SECRET not configured');
  if (secret.length < MIN_SECRET_LENGTH) {
    throw new Error(
      `SESSION_SECRET must be at least ${MIN_SECRET_LENGTH} characters (got ${secret.length}). ` +
      `Generate one with: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
    );
  }
  return createHash('sha256').update(secret).digest();
}

/** Seal `plaintext` under `key` (sessionKey), bound to `aad` when given. */
export function sealEnvelope(key: Buffer, plaintext: string, aad?: Buffer): Buffer {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  if (aad) cipher.setAAD(aad);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
}

/**
 * The plaintext of an envelope sealEnvelope made with the same `key` and
 * `aad`. Throws when it doesn't open (wrong key, wrong `aad`, tampered, or
 * shorter than ENVELOPE_MIN_LENGTH).
 */
export function openEnvelope(key: Buffer, data: Buffer, aad?: Buffer): string {
  if (data.length < ENVELOPE_MIN_LENGTH) throw new Error('Token too short');
  const iv = data.subarray(0, IV_LENGTH);
  const tag = data.subarray(IV_LENGTH, ENVELOPE_MIN_LENGTH);
  const encrypted = data.subarray(ENVELOPE_MIN_LENGTH);

  const decipher = createDecipheriv(ALGORITHM, key, iv);
  if (aad) decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
}
