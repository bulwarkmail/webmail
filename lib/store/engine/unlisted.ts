/** Accounts the store holds data of and the session no longer lists: a share that was taken away. */

import type { SyncContext } from '../area';
import type { StorageAdapter } from '../storage';
import { TransportError, type StoreSession } from './transport';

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
function unlistedAccounts(db: StorageAdapter, session: StoreSession): string[] {
  const listed = listedAccounts(session);
  if (!listed) return [];
  return db.all<{ jmap: string }>('SELECT jmap FROM sync_state UNION SELECT jmap FROM object')
    .map((row) => row.jmap)
    .filter((jmap) => !listed.has(jmap));
}

/**
 * Whether this is still the login's session on the server. A page reads its
 * session when it connects and can keep it for days, so one made before a
 * share was given doesn't list that share either.
 */
async function isCurrent(ctx: SyncContext): Promise<boolean> {
  const { state } = ctx.session;
  if (!state) return false;
  try {
    const answer = await ctx.transport.request([['Core/echo', {}, '0']], ['urn:ietf:params:jmap:core']);
    return answer.sessionState === state;
  } catch (error) {
    if (error instanceof TransportError) return false;
    throw error;
  }
}

/**
 * The accounts whose data is to go: kept here, and not listed by a session
 * the server confirms. None when it can't be asked. Costs a request only
 * when there is such an account.
 */
export async function accountsToForget(ctx: SyncContext): Promise<string[]> {
  const unlisted = unlistedAccounts(ctx.db, ctx.session);
  if (unlisted.length === 0 || !(await isCurrent(ctx)) || ctx.stopped()) return [];
  return unlisted;
}
