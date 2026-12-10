/**
 * Where the JMAP client hands over to offline mode (#523, lib/offline/).
 * The client knows nothing about the local store: it asks these hooks whether
 * to skip the network, gives them what the server answered, and asks them for
 * an answer when the network is gone. Nothing is registered while offline
 * mode is off for every account, so the client then behaves as before.
 *
 * Kept on globalThis: Next can bundle the client module more than once, and
 * every copy has to find the same hooks.
 */
import type { OfflineHooks } from './core/offline';

const KEY = '__bulwarkOfflineHooks';

type HookGlobal = typeof globalThis & { [KEY]?: OfflineHooks | null };

export function setOfflineHooks(hooks: OfflineHooks | null): void {
  (globalThis as HookGlobal)[KEY] = hooks;
}

export function getOfflineHooks(): OfflineHooks | null {
  return (globalThis as HookGlobal)[KEY] ?? null;
}
