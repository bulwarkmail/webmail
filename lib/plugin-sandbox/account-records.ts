// Records the host keeps about a plugin that can carry the signed-in
// account's data: the actions it set last time (labels such as a contact's
// name), its sidebar rows (birthday names, parcel states) and its keyword
// badges. They used to be kept per plugin for everyone using this browser and
// stayed after signing out, so the next person saw the last one's row labels
// until the plugin had started.
//
// Now each is kept per account, as a host-only key under the plugin's own
// prefix (storage-scope.ts hostOnlyPluginKey): signing the account out
// deletes it with the account's plugin storage, removing the plugin deletes
// it with the rest of the plugin's keys, and another account reads nothing.
// Remembered slot offers, frame heights and shouldShow answers hold no account
// data and stay per plugin.

import { useAccountStore } from '@/stores/account-store';
import { hostOnlyPluginKey } from './storage-scope';

export type AccountRecordName = 'actions' | 'sidebar-rows' | 'keyword-badges' | 'reader-notices' | 'slot-narrowing';

function keyOf(pluginId: string, name: AccountRecordName, accountId = useAccountStore.getState().activeAccountId): string | null {
  return accountId ? hostOnlyPluginKey(pluginId, accountId, name) : null;
}

/** The account signed in now, for a record kept for it later. */
export function currentRecordAccount(): string | null {
  return useAccountStore.getState().activeAccountId ?? null;
}

/** The record for the account signed in now, or null. `legacyKey`: where it used to be kept for everyone; removed. */
export function readAccountRecord(pluginId: string, name: AccountRecordName, legacyKey?: string, accountId?: string | null): string | null {
  try {
    if (legacyKey) localStorage.removeItem(legacyKey);
    const key = accountId === undefined ? keyOf(pluginId, name) : keyOf(pluginId, name, accountId);
    return key ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

/** Keep (or with null, drop) the record for the account signed in now; nothing when nobody is. */
export function writeAccountRecord(pluginId: string, name: AccountRecordName, value: string | null, accountId?: string | null): void {
  const key = accountId === undefined ? keyOf(pluginId, name) : keyOf(pluginId, name, accountId);
  if (!key) return;
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Storage blocked or full: the next page load waits for the plugin.
  }
}
