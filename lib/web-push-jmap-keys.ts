// For mail servers that take a push subscription only with `keys` (Fastmail):
// what they push is encrypted for the relay (RFC 8291). Kept per login in
// localStorage, never in the worker cache.

import { isJmapSetError, jmapErrorProperties, jmapErrorType } from '@/lib/jmap/core/errors';
import { WebPushStepError } from '@/lib/web-push-errors';

export interface RelayJmapKeys {
  p256dh: string;
  auth: string;
}

const REQUIRES_KEYS_PREFIX = 'bulwark.push.requiresKeys.v2.';
const SUBSCRIPTION_KEYS_PREFIX = 'bulwark.push.subscriptionKeys.v2.';
// Unpadded base64url, bounded so a relay cannot stuff arbitrary data into storage.
const BASE64URL_KEY = /^[A-Za-z0-9_-]{1,256}$/;

function requiresKeysKey(loginKey: string): string {
  return REQUIRES_KEYS_PREFIX + loginKey;
}

function subscriptionKeysKey(loginKey: string): string {
  return SUBSCRIPTION_KEYS_PREFIX + loginKey;
}

export function parseRelayJmapKeys(body: unknown): RelayJmapKeys | null {
  if (!body || typeof body !== 'object') return null;
  const keys = (body as { jmapKeys?: unknown }).jmapKeys;
  if (!keys || typeof keys !== 'object') return null;
  const { p256dh, auth } = keys as { p256dh?: unknown; auth?: unknown };
  if (typeof p256dh !== 'string' || typeof auth !== 'string') return null;
  if (!BASE64URL_KEY.test(p256dh) || !BASE64URL_KEY.test(auth)) return null;
  return { p256dh, auth };
}

export async function readRelayJmapKeys(res: Response): Promise<RelayJmapKeys | null> {
  if (typeof res.json !== 'function') return null;
  return parseRelayJmapKeys(await res.json().catch(() => null));
}

export function sameRelayJmapKeys(a: RelayJmapKeys, b: RelayJmapKeys | null): boolean {
  return b !== null && a.p256dh === b.p256dh && a.auth === b.auth;
}

export function readRequiresKeys(loginKey: string): boolean {
  return localStorage.getItem(requiresKeysKey(loginKey)) === '1';
}

export function writeRequiresKeys(loginKey: string, required: boolean): void {
  if (required) localStorage.setItem(requiresKeysKey(loginKey), '1');
  else localStorage.removeItem(requiresKeysKey(loginKey));
}

export function readStoredSubscriptionKeys(loginKey: string): RelayJmapKeys | null {
  const raw = localStorage.getItem(subscriptionKeysKey(loginKey));
  if (!raw) return null;
  try {
    return parseRelayJmapKeys({ jmapKeys: JSON.parse(raw) });
  } catch {
    return null;
  }
}

export function writeStoredSubscriptionKeys(loginKey: string, keys: RelayJmapKeys | null): void {
  if (keys) localStorage.setItem(subscriptionKeysKey(loginKey), JSON.stringify(keys));
  else localStorage.removeItem(subscriptionKeysKey(loginKey));
}

export function clearLoginJmapKeys(loginKey: string): void {
  localStorage.removeItem(requiresKeysKey(loginKey));
  localStorage.removeItem(subscriptionKeysKey(loginKey));
}

/** Whether the mail server refused a PushSubscription over `keys` (RFC 8620 §7.2). */
export function isRefusedKeysProperty(err: unknown): boolean {
  return isJmapSetError(err) && jmapErrorType(err) === 'invalidProperties' && jmapErrorProperties(err).includes('keys');
}

/**
 * Create a JMAP PushSubscription without keys by default, retrying once with
 * the relay's public keys when the mail server refuses the keyless request
 * over `keys`. If this login already needed keys, send them on the first try
 * and fall back to keyless if the server later refuses `keys`.
 */
export async function createSubscriptionWithKeyFallback<T>(opts: {
  loginKey: string;
  relayKeys: RelayJmapKeys | null;
  createOnce: (keys: RelayJmapKeys | null) => Promise<T>;
}): Promise<{ created: T; usedKeys: RelayJmapKeys | null }> {
  const initialKeys = readRequiresKeys(opts.loginKey) && opts.relayKeys ? opts.relayKeys : null;
  try {
    return { created: await opts.createOnce(initialKeys), usedKeys: initialKeys };
  } catch (err) {
    if (!isRefusedKeysProperty(err)) throw err;
    if (initialKeys) {
      writeRequiresKeys(opts.loginKey, false);
      return { created: await opts.createOnce(null), usedKeys: null };
    }
    if (!opts.relayKeys) {
      throw new WebPushStepError(
        'relay-no-encryption',
        "This mail server only sends encrypted notifications, and your relay can't read them yet. Update the relay.",
      );
    }
    return { created: await opts.createOnce(opts.relayKeys), usedKeys: opts.relayKeys };
  }
}
