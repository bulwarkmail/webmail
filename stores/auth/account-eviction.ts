import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { forgetLoginContacts } from '@/stores/contact-store';
import { forgetLoginCalendars, useCalendarStore } from '@/stores/calendar-store';
import { subscriptionOwner } from '@/stores/calendar/calendar-kinds';
import { forgetLoginTasks } from '@/stores/task-store';
import { useAccountStore } from '@/stores/account-store';
import { evictAccount, forgetAccountRows } from '@/lib/account-state-manager';
import { clearPluginStorageForAccount } from '@/lib/plugin-sandbox/storage-scope';
import { forgetPrincipals } from '@/lib/delegation/known-principals';
import type { AuthSet } from './types';
import { closingSlots, clearSlotCredentials } from './slot-credentials';
import { clients } from './connected-clients';
import { clearRefreshTimer } from './refresh-schedule';

/** An account that needs a new sign-in: its client, renewals, rows and credentials go. */

/**
 * A login that is removed, or has no client for longer: its mail rows, cards,
 * calendars, events and tasks leave the lists. Ids repeat across logins, so
 * nothing done to them could go anywhere but to another login's namesakes.
 * Views that hold one of its messages or folders themselves (Pro tabs) look
 * up their login's client again on the revision and show nothing of it.
 */
export function forgetLoginRows(set: AuthSet, accountId: string, activeClient: IJMAPClient | null): void {
  forgetAccountRows(accountId, activeClient);
  forgetLoginContacts(accountId);
  forgetLoginCalendars(accountId);
  forgetLoginTasks(accountId);
  set((state) => ({ connectedAccountsRevision: state.connectedAccountsRevision + 1 }));
}

/**
 * Drop the calendar subscriptions of a login being signed out: they persist
 * across account switches, and their feed URLs are often secret.
 */
export function forgetCalendarSubscriptions(client: IJMAPClient): void {
  try {
    useCalendarStore.getState().forgetICalSubscriptions(subscriptionOwner(client));
  } catch {
    // A client that cannot name its server and login owns no subscription.
  }
}

/**
 * Clear a failed session, retaining only its sign-in target. Its local data
 * waits like any evicted account's (lib/offline/device-wipe.ts).
 */
export async function requireAccountSignIn(accountId: string, activeClient: IJMAPClient | null): Promise<void> {
  const accountStore = useAccountStore.getState();
  const account = accountStore.getAccountById(accountId);
  if (!account) return;
  clearRefreshTimer(accountId);
  const client = clients.get(accountId);
  if (client) forgetCalendarSubscriptions(client);
  try { client?.disconnect(); } catch { /* finish cleanup even if disconnected */ }
  clients.delete(accountId);
  evictAccount(accountId);
  forgetAccountRows(accountId, activeClient);
  accountStore.requireSignIn(accountId);
  forgetPrincipals(accountId);
  clearPluginStorageForAccount(accountId);
  closingSlots.add(account.cookieSlot);
  void clearSlotCredentials(account.cookieSlot, account.authMode === 'oauth');
}
