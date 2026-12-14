import { JMAPClient } from '@/lib/jmap/client';

/** The JMAP client of each signed-in account. */

/** Accounts the server refused during a connect that hasn't reported back yet. */
export const refusedAtConnect = new Set<string>();

/** A client that's connected: what the server said on the way there is over. */
export function holdClient(accountId: string, client: JMAPClient): void {
  clients.set(accountId, client);
  refusedAtConnect.delete(accountId);
}

// Multi-account state: per-account JMAP clients and refresh timers
export const clients = new Map<string, JMAPClient>();

/** Test helper: the store's own clients come from signing in. */
export function setClientForTests(accountId: string, client: JMAPClient): void {
  clients.set(accountId, client);
}
