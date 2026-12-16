// api.storage.onChange: a plugin's frames and its background hear when one of
// its storage keys changes, wherever the change came from:
//
// - a set or remove in any frame of the plugin in this tab (host-api-storage.ts)
// - another tab of this browser (the browser's `storage` event)
// - another browser of the account, for keys kept with `{ sync: true }`
//   (synced-prefs.ts writes what arrives)
//
// Only changes of the signed-in account's keys go out; a frame never hears
// about another account's storage or another plugin's.

import { useAccountStore } from '@/stores/account-store';
import { forEachInstance } from './host-bridge';
import { onSyncedStorageApplied } from './synced-prefs';

const PREFIX = 'plugin:';

/** `plugin:<pluginId>:@<account>:<key>` → its parts, or null for any other key. */
export function parsePluginStorageKey(storageKey: string): { pluginId: string; accountId: string; key: string } | null {
  if (!storageKey.startsWith(PREFIX)) return null;
  const rest = storageKey.slice(PREFIX.length);
  const at = rest.indexOf(':@');
  if (at <= 0) return null;
  const pluginId = rest.slice(0, at);
  const afterAt = rest.slice(at + 2);
  const colon = afterAt.indexOf(':');
  if (colon < 0) return null;
  let accountId: string;
  try {
    accountId = decodeURIComponent(afterAt.slice(0, colon));
  } catch {
    return null;
  }
  return { pluginId, accountId, key: afterAt.slice(colon + 1) };
}

function parseValue(serialized: string | null): unknown {
  if (serialized === null) return null;
  try { return JSON.parse(serialized); } catch { return null; }
}

/**
 * Tell every frame of `pluginId` that `key` changed. `serialized` is the new
 * value's JSON, null when the key was removed.
 */
export function notifyPluginStorageChange(pluginId: string, accountId: string | null, key: string, serialized: string | null): void {
  const active = useAccountStore.getState().activeAccountId;
  // Signed out, a plugin's keys sit under "signed-out" (host-api-storage.ts).
  if ((accountId ?? 'signed-out') !== (active ?? 'signed-out')) return;
  const value = parseValue(serialized);
  forEachInstance(pluginId, (instance) => instance.sendStorageChange(key, value, serialized === null));
}

let watching = false;

/** Start listening for other tabs' and other browsers' changes, once per page. */
export function watchPluginStorage(): void {
  if (watching || typeof window === 'undefined') return;
  watching = true;
  window.addEventListener('storage', (event) => {
    // A storage.clear() elsewhere: frames read again when they need to.
    if (!event.key || event.storageArea !== window.localStorage) return;
    const parsed = parsePluginStorageKey(event.key);
    if (!parsed) return;
    notifyPluginStorageChange(parsed.pluginId, parsed.accountId, parsed.key, event.newValue);
  });
  onSyncedStorageApplied((pluginId, accountId, key, serialized) => {
    notifyPluginStorageChange(pluginId, accountId, key, serialized);
  });
}
