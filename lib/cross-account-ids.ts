import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { getClientByLocalAccountId } from '@/stores/client-registry';

/**
 * Ids of entities the Pro shell aggregates across logins (calendars, events,
 * address books, contact cards): "<localAccountId>::<id>". EVERY aggregated
 * login is namespaced, including the active one, so an id stably identifies
 * (login, entity) whichever login is active: otherwise switching logins
 * flipped the id form and broke mutation routing and selection. Invariant:
 * an entity is namespaced iff it carries a `localAccountId`, and its
 * `originalId` holds the raw id. Single-login paths carry no localAccountId
 * and keep raw ids.
 *
 * This is a different namespace from the shared-account ids of
 * `lib/jmap/scoped-ids.ts` ("<accountId>:<id>", one JMAP account of one
 * login); an id can carry both.
 */
export const CROSS_ACCOUNT_ID_DELIMITER = '::';

export function buildCrossAccountIdPrefix(localAccountId: string): string {
  return `${localAccountId}${CROSS_ACCOUNT_ID_DELIMITER}`;
}

/** The id fields of an entity in a list that joins several logins. */
export function loginIds(entity: { id: string; originalId?: string }, localAccountId: string) {
  return {
    id: `${buildCrossAccountIdPrefix(localAccountId)}${entity.id}`,
    originalId: entity.originalId ?? entity.id,
    localAccountId,
  };
}

/** Every key of `ids` (an id set like calendarIds) with the login's prefix. */
export function loginKeys<T>(ids: Record<string, T>, localAccountId: string): Record<string, T> {
  const prefix = buildCrossAccountIdPrefix(localAccountId);
  return Object.fromEntries(Object.entries(ids).map(([id, value]) => [prefix + id, value]));
}

/**
 * Strip the login prefix from an id (if present). Used before passing ids
 * back to a JMAP client, since the prefix only exists to keep multi-login
 * ids unique inside the client-side stores.
 */
export function stripLocalAccountPrefix(id: string, localAccountId?: string): string {
  if (!localAccountId) return id;
  const prefix = buildCrossAccountIdPrefix(localAccountId);
  return id.startsWith(prefix) ? id.slice(prefix.length) : id;
}

/** The login and raw id of an id; `localAccountId` is null for a raw id. */
export function splitLoginId(id: string): { localAccountId: string | null; raw: string } {
  const idx = id.indexOf(CROSS_ACCOUNT_ID_DELIMITER);
  return idx >= 0
    ? { localAccountId: id.slice(0, idx), raw: id.slice(idx + CROSS_ACCOUNT_ID_DELIMITER.length) }
    : { localAccountId: null, raw: id };
}

/**
 * The client of the login that owns an aggregated entity: mutations go
 * through it, since the active client (passed in by the page) could be on
 * a different server entirely. The active client is used when
 * `localAccountId` is unset. When no client is registered for it, this
 * throws "Not connected": ids repeat across accounts, so through another
 * login the same id is another entity.
 *
 * Lookup goes through `client-registry` (not a direct auth-store import)
 * to avoid a top-level cycle: auth-store already imports the feature
 * stores to bootstrap them after login.
 */
export function resolveAccountClient<T extends IJMAPClient>(active: T, localAccountId?: string | null): T {
  if (!localAccountId) return active;
  const lookup = getClientByLocalAccountId(localAccountId) as T | undefined;
  if (!lookup) throw new Error('Not connected');
  return lookup;
}
