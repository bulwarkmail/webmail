import { answerFor } from './calls';
import { jmapError, jmapSetError, type JmapErrorInfo } from './errors';
import type { JmapResponse } from './protocol';

/**
 * A ShareNotification (RFC 9670 §3): someone changed this user's rights on
 * one of their collections. `oldRights` null = newly shared, `newRights`
 * null = access revoked.
 */
export interface JmapShareNotification {
  id: string;
  created: string;
  changedBy: { name: string; email: string | null; principalId: string | null };
  objectType: 'Mailbox' | 'Calendar' | 'AddressBook' | 'FileNode' | string;
  objectAccountId: string;
  objectId: string;
  name: string;
  oldRights: Record<string, boolean> | null;
  newRights: Record<string, boolean> | null;
}

export function confirmDismissal(response: JmapResponse, type: 'CalendarEventNotification' | 'ShareNotification', failure: string, ids: readonly string[]): void {
  // A dismissal the server refused comes back on the next load.
  const [name, result] = answerFor(response, '0') ?? [];
  if (name !== `${type}/set`) {
    throw jmapError(`${failure}: ${result?.description || result?.type || 'no response'}`, result);
  }
  // One that is gone already is as good as dismissed.
  const kept = Object.values((result?.notDestroyed ?? {}) as Record<string, JmapErrorInfo>).find((error) => error?.type !== "notFound");
  if (kept) throw jmapSetError(`${failure}: ${kept.description || kept.type || 'unknown error'}`, kept);
  const destroyed = new Set(result?.destroyed ?? []);
  if (ids.some(id => !destroyed.has(id) && result?.notDestroyed?.[id]?.type !== 'notFound')) {
    throw new Error(`${failure}: no response`);
  }
}
