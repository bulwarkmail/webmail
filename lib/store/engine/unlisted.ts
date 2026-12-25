/** Accounts the store holds data of and the session no longer lists: a share that was taken away. */

import type { StorageAdapter } from '../storage';
import type { StoreSession } from './transport';

/**
 * What the session lists, or null when it isn't whole and so says nothing
 * about what's gone: an answer given without credentials has no accounts, and
 * one that names no main account, or doesn't list it, was cut short.
 */
function listedAccounts(session: StoreSession): Set<string> | null {
  const listed = new Set(Object.keys(session.accounts ?? {}));
  const main = Object.values(session.primaryAccounts ?? {});
  if (main.length === 0 || !main.every((jmap) => listed.has(jmap))) return null;
  return listed;
}

/** Every synced account has a row in sync_state, until all of its data is gone. */
export function unlistedAccounts(db: StorageAdapter, session: StoreSession): string[] {
  const listed = listedAccounts(session);
  if (!listed) return [];
  return db.all<{ jmap: string }>('SELECT jmap FROM sync_state UNION SELECT jmap FROM object')
    .map((row) => row.jmap)
    .filter((jmap) => !listed.has(jmap));
}
