/**
 * Ids of objects in another account of the login (a shared or group account),
 * as the client hands them to the stores: "<accountId>:<id>". Objects of the
 * primary account keep their bare id. JMAP ids never contain ':' (RFC 8620
 * section 1.2), so the first ':' always separates the two.
 */

export function scopedId(accountId: string, id: string): string {
  return `${accountId}:${id}`;
}

/** Every key of `record` (an id set like calendarIds) scoped to `accountId`. */
export function scopedKeys<T>(record: Record<string, T>, accountId: string): Record<string, T> {
  return Object.fromEntries(Object.entries(record).map(([id, value]) => [scopedId(accountId, id), value]));
}

/** The account and bare id of a scoped id; null for a bare id. */
export function splitScopedId(id: string): { accountId: string; id: string } | null {
  const sep = id.indexOf(':');
  return sep > 0 ? { accountId: id.slice(0, sep), id: id.slice(sep + 1) } : null;
}
