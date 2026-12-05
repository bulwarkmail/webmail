import type { IJMAPClient } from '@/lib/jmap/client-interface';

// Per client and account, once a session: the event editor asks on every opening.
const loaded = new WeakMap<IJMAPClient, Map<string, Promise<string[]>>>();

/**
 * The categories the account's events have (#1820), for the event editor to
 * offer beside those of the events loaded. Nothing where the client or the
 * server fails to list them, and a failure is asked again next time.
 */
export function loadAccountCategories(client: IJMAPClient, accountId: string): Promise<string[]> {
  let accounts = loaded.get(client);
  if (!accounts) loaded.set(client, accounts = new Map());
  let names = accounts.get(accountId);
  if (!names) {
    // A client that throws instead of rejecting must not break the editor either.
    names = Promise.resolve().then(() => client.getCalendarEventKeywords(accountId)).catch(() => {
      accounts.delete(accountId);
      return [];
    });
    accounts.set(accountId, names);
  }
  return names;
}
