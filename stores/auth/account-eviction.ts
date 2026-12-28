import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { forgetCalendarSubscriptionsForOwner } from '@/stores/calendar/persisted-cleanup';
import { subscriptionOwner } from '@/stores/calendar/calendar-kinds';
import { useAccountStore } from '@/stores/account-store';
import { evictAccount, forgetAccountRows, forgetRegisteredLogins } from '@/lib/account-state-manager';
import { clearPluginStorageForAccount } from '@/lib/plugin-sandbox/storage-scope';
import { forgetPrincipals } from '@/lib/delegation/known-principals';
import type { AuthSet } from './types';
import { closingSlots, clearReleasedSlots } from './slot-credentials';
import { clients } from './connected-clients';
import { clearRefreshTimer } from './refresh-schedule';
import { releaseSlots } from './session-ownership';

/**
 * A login that is removed, or has no client for longer: its mail rows, cards,
 * calendars, events and tasks leave the lists. Ids repeat across logins, so
 * nothing done to them could go anywhere but to another login's namesakes.
 * Views that hold one of its messages or folders themselves (Pro tabs) look
 * up their login's client again on the revision and show nothing of it.
 */
export function forgetLoginRows(set: AuthSet, accountId: string, activeClient: IJMAPClient | null): void {
  forgetAccountRows(accountId, activeClient);
  forgetRegisteredLogins(accountId);
  set((state) => ({ connectedAccountsRevision: state.connectedAccountsRevision + 1 }));
}

/**
 * Drop the calendar subscriptions of a login being signed out: they persist
 * across account switches, and their feed URLs are often secret.
 */
export function forgetCalendarSubscriptions(client: IJMAPClient): void {
  try {
    forgetCalendarSubscriptionsForOwner(subscriptionOwner(client));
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
  forgetRegisteredLogins(accountId);
  const released = releaseSlots(account, { evicted: true });
  accountStore.requireSignIn(accountId);
  forgetPrincipals(accountId);
  clearPluginStorageForAccount(accountId, { keepSettings: !account.impersonated });
  for (const slot of released) closingSlots.add(slot);
  void clearReleasedSlots(account, released);
}
