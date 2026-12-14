import { randomBytes } from 'node:crypto';
import { getStatePath } from '@/lib/admin/paths';
import type { CollectionOptions } from '@/lib/shared-store';

export const DAY_MS = 86400000;

/**
 * One JSON document per organizer, named by the hash of their login.
 * Offered times lie within about a year of creation; the TTL also expires
 * accounts that stopped using the feature.
 */
export function schedulingCollection(dir: string): CollectionOptions {
  return {
    ttlMs: 400 * DAY_MS,
    local: {
      dir: () => getStatePath(dir),
      file: id => id + '.json',
      idOf: path => /^[a-f0-9]{64}\.json$/.test(path) ? path.slice(0, -5) : null,
      mode: 0o600,
    },
  };
}

export const isOwnerId = (owner: string) => /^[a-f0-9]{64}$/.test(owner);

/** An unguessable id for a guest link, page or request. */
export const randomKey = () => randomBytes(24).toString('hex');

export function parseRows<T>(data?: Buffer | null): T[] {
  return data ? JSON.parse(data.toString()) : [];
}

export function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}
