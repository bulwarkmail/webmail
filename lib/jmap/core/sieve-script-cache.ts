/**
 * The script lists read a moment ago (see getSieveScripts), by account. In a
 * file of its own because everything ./sieve exports is a client method.
 */
import type { SieveScript } from './sieve';
import type { JmapTransport } from './transport';

export const sieveScriptsCache = new WeakMap<JmapTransport, Map<string, { at: number; promise: Promise<SieveScript[]> }>>();

/** For every write that can change a script or which one is active. */
export function invalidateSieveScriptsCache(t: JmapTransport, accountId: string): void {
  sieveScriptsCache.get(t)?.delete(accountId);
}
