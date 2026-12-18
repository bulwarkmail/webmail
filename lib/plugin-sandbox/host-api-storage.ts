// api.storage: a plugin's own keys in localStorage, per signed-in account.

import type { ApiMethods } from './api-method';
import { useAccountStore } from '@/stores/account-store';
import { claimLegacyPluginStorage, pluginStoragePrefix } from './storage-scope';
import { isSyncedStorageKey, stampSyncedStorage, stampSyncedStorageRemoved } from './synced-prefs';
import { readObject } from './host-api-input';
import { notifyPluginStorageChange } from './storage-events';

/** The signed-in account's namespace; see storage-scope.ts. */
function storagePrefix(pluginId: string): string {
  const accountId = useAccountStore.getState().activeAccountId;
  if (!accountId) return pluginStoragePrefix(pluginId, 'signed-out');
  claimLegacyPluginStorage(pluginId, accountId);
  return pluginStoragePrefix(pluginId, accountId);
}

function storageGet(pluginId: string, key: string): unknown {
  if (typeof window === 'undefined') return null;
  const raw = window.localStorage.getItem(storagePrefix(pluginId) + key);
  if (raw === null) return null;
  try { return JSON.parse(raw); } catch { return null; }
}
/**
 * What one plugin may keep per account in localStorage. The host's own
 * stores (sign-in, settings) live in the same 5-10 MB browser quota, so a
 * plugin that filled it would break them.
 */
export const PLUGIN_STORAGE_QUOTA_BYTES = 1024 * 1024;

/**
 * `{ sync: true }` keeps the key in the account's synced settings (#1327):
 * the value reaches every browser of the account, and later sets and removes
 * of the key follow it there. Up to 16 KB per plugin.
 */
function storageSet(pluginId: string, key: string, value: unknown, options?: unknown): void {
  if (typeof window === 'undefined') return;
  if (typeof key !== 'string' || key.length === 0 || key.length > 256) {
    throw new Error('storage.set: key must be a string of 1-256 characters');
  }
  const sync = readObject(options, 'storage.set', 'options', ['sync'], true).sync;
  if (sync !== undefined && typeof sync !== 'boolean') throw new Error('storage.set: sync must be true or false');
  const prefix = storagePrefix(pluginId);
  const serialized = JSON.stringify(value);
  if (serialized === undefined) throw new Error('storage.set: value is not JSON-serialisable');
  let used = 0;
  for (let i = 0; i < window.localStorage.length; i++) {
    const k = window.localStorage.key(i);
    if (!k?.startsWith(prefix) || k === prefix + key) continue;
    used += k.length + (window.localStorage.getItem(k)?.length ?? 0);
  }
  // UTF-16 code units, which is what browsers count against the quota.
  if (used + prefix.length + key.length + serialized.length > PLUGIN_STORAGE_QUOTA_BYTES) {
    throw new Error(`Plugin storage is full (${Math.round(PLUGIN_STORAGE_QUOTA_BYTES / 1024)} KB per account)`);
  }
  const accountId = useAccountStore.getState().activeAccountId;
  // Signed out there is no account to sync with.
  if (accountId && (sync === true || isSyncedStorageKey(pluginId, accountId, key))) {
    stampSyncedStorage(pluginId, accountId, key, serialized, window.localStorage.getItem(prefix + key));
  }
  const previous = window.localStorage.getItem(prefix + key);
  window.localStorage.setItem(prefix + key, serialized);
  // The same value again is no change: a listener that writes back must not loop.
  if (previous !== serialized) notifyPluginStorageChange(pluginId, accountId, key, serialized);
}
function storageRemove(pluginId: string, key: string): void {
  if (typeof window === 'undefined') return;
  const accountId = useAccountStore.getState().activeAccountId;
  if (accountId && typeof key === 'string') stampSyncedStorageRemoved(pluginId, accountId, key);
  const storageKey = storagePrefix(pluginId) + key;
  if (window.localStorage.getItem(storageKey) === null) return;
  window.localStorage.removeItem(storageKey);
  notifyPluginStorageChange(pluginId, accountId, key, null);
}
function storageKeys(pluginId: string): string[] {
  if (typeof window === 'undefined') return [];
  const prefix = storagePrefix(pluginId);
  const out: string[] = [];
  for (let i = 0; i < window.localStorage.length; i++) {
    const k = window.localStorage.key(i);
    if (k?.startsWith(prefix)) out.push(k.slice(prefix.length));
  }
  return out;
}

/** Storage needs no permission: each plugin only ever reaches its own keys. */
export const STORAGE_METHODS: ApiMethods = {
  'storage.get': { permission: null, run: (plugin, args) => storageGet(plugin.id, args[0] as string) },
  'storage.set': { permission: null, run: (plugin, args) => { storageSet(plugin.id, args[0] as string, args[1], args[2]); } },
  'storage.remove': { permission: null, run: (plugin, args) => { storageRemove(plugin.id, args[0] as string); } },
  'storage.keys': { permission: null, run: (plugin) => storageKeys(plugin.id) },
};
