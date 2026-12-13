import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { readCalendarView, setCalendarViewAside, useCalendarStore } from '@/stores/calendar-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useAccountStore, type AccountEntry } from '@/stores/account-store';
import { debug } from '@/lib/debug';
import { replaceWindowLocation, getPathPrefix, getLocaleFromPath } from '@/lib/browser-navigation';
import { clearDesktopCertificateChoices, clearDesktopCrashFiles, clearKeystoreGrants } from '@/lib/desktop/keystore-grants';
import { notifyParent } from '@/lib/iframe-bridge';
import { restoreAccount, clearAllStores, evictAccount, evictAll } from '@/lib/account-state-manager';
import { accountRefusedByDesktopPolicy } from '@/lib/desktop/refused-accounts';
import { clearAllPluginStorage, clearPluginStorageForAccount } from '@/lib/plugin-sandbox/storage-scope';
import { broadcastSignOut, passSignOutGates, purgeSignedOutData, runBeforeSignOut, type SignOutCleanupOptions } from '@/lib/sign-out-cleanup';
import { forgetPrincipals } from '@/lib/delegation/known-principals';
import { useSearchHistoryStore } from '@/stores/search-history-store';
import { useCalendarNotificationStore } from '@/stores/calendar-notification-store';
import { authHooks } from '@/lib/plugin-hooks';
import { readEvicted } from '@/lib/offline/state';
import type { AuthState, AuthSet, AuthGet } from './types';
import { closingSlots, clearSlotCredentials, clearAllCredentials, shouldEndProviderSession, pickEndSessionSlot } from './slot-credentials';
import { clients } from './connected-clients';
import { noteRefusedLogin } from './client-events';
import { forgetLoginRows, forgetCalendarSubscriptions } from './account-eviction';
import { loadIdentities, resumeSettingsSync, identityFields } from './identities';
import { finishSignOut } from './login-redirect';
import { clearRefreshTimer, clearAllRefreshTimers } from './refresh-schedule';
import { initializeFeatureStores, signedInState } from './session-activation';
import { DEMO_SERVER_URL } from './demo-session';

/** Signing out of one account or of all. */

function performFullLogout(set: AuthSet, options: SignOutCleanupOptions & { activeAccountId?: string | null } = {}): void {
  // A session that ran out comes back with the next sign-in, mostly to the
  // same account: its calendar view waits for it (#1790).
  const keptCalendarView = options.keepLocalStore && options.activeAccountId ? readCalendarView(options.activeAccountId) : null;
  useSettingsStore.getState().disableSync();
  // With settings sync on, the local settings and templates are a copy of the
  // signed-out account's server file. Left in place, the next account to sign
  // in here would show them and push them to its own file (#1185).
  useSettingsStore.getState().forgetSyncedSettings();

  set({
    isAuthenticated: false,
    isLoading: false,
    isRateLimited: false,
    rateLimitUntil: null,
    serverUrl: null,
    username: null,
    client: null,
    identities: [],
    primaryIdentity: null,
    authMode: 'basic',
    rememberMe: false,
    accessToken: null,
    tokenExpiresAt: null,
    connectionLost: false,
    error: null,
    activeAccountId: null,
    isDemoMode: false,
  });

  clearAllStores();
  // Calendar subscriptions outlive account switches, but their feed URLs are
  // often secret: nobody is signed in any more, so none may stay behind.
  useCalendarStore.getState().clearICalSubscriptions();
  useSearchHistoryStore.getState().clearRecentSearches();
  useCalendarNotificationStore.getState().clearAll();
  clearAllPluginStorage();

  // Remove persisted state AFTER the final set() so the persist middleware
  // doesn't re-write stale values.
  try { localStorage.removeItem('auth-storage'); } catch { /* noop */ }
  useAccountStore.setState({ activeAccountId: null });
  if (useAccountStore.getState().accounts.length === 0) {
    try { localStorage.removeItem('account-registry'); } catch { /* noop */ }
  }
  // A dropped account's data outlives anyone else's sign-out. The account that
  // signed out takes its own along when it leaves the registry.
  purgeSignedOutData({ keepLocalStore: options.keepLocalStore || Object.keys(readEvicted()).length > 0 });
  if (keptCalendarView) setCalendarViewAside(keptCalendarView);
  // Other tabs still hold the accounts' mail in memory.
  broadcastSignOut();
}

/**
 * How long sign-out waits for plugins to tidy up. Plugins observe sign-out;
 * they cannot stop it or hold it up, or a plugin could keep the user signed
 * in on a shared computer.
 */
export const LOGOUT_HOOK_BUDGET_MS = 2000;

/** Within the sign-out's budget: an unreachable server doesn't hold it up. */
function endPushForSignOut(signingOut: Iterable<IJMAPClient>): Promise<void> {
  return Promise.race([
    (async () => {
      const { endWebPushForSignOut } = await import('@/lib/web-push');
      for (const client of signingOut) await endWebPushForSignOut(client);
    })().catch(() => undefined),
    new Promise<void>((resolve) => setTimeout(resolve, LOGOUT_HOOK_BUDGET_MS)),
  ]);
}

function beforeLogoutHooks(accountId: string, options: SignOutCleanupOptions = {}): Promise<void> {
  return Promise.race([
    Promise.all([authHooks.onBeforeLogout.emit({ accountId }), runBeforeSignOut(accountId, options)]).then(() => {}),
    new Promise<void>((resolve) => setTimeout(resolve, LOGOUT_HOOK_BUDGET_MS)),
  ]);
}

export function signOutActions(set: AuthSet, get: AuthGet): Pick<AuthState, 'logout' | 'removeAccount' | 'logoutAll'> {
  return {
     logout: async (options) => {
      const state = get();
      const wasDemoMode = state.isDemoMode;
      const wasOAuth = state.authMode === 'oauth';
      const accountId = state.activeAccountId;
      const accountStore = useAccountStore.getState();
      const account = accountId ? accountStore.getAccountById(accountId) : null;
      const slot = account?.cookieSlot ?? 0;
      // `options` can be a click event when the action is wired straight to onClick.
      const userInitiated = options?.endProviderSession !== false;
      const keepLocalData = options?.keepLocalData === true;
      const endProviderSession = userInitiated && !wasDemoMode && shouldEndProviderSession(account);

      // Signing out on purpose may be stopped by the user (unsent mail in
      // the offline outbox would be lost); an automatic one may not.
      if (userInitiated && !(await passSignOutGates(accountId ?? 'all'))) return;

      await beforeLogoutHooks(accountId ?? 'all', { keepLocalStore: keepLocalData, userInitiated });
      // A session that only ran out comes back with the next sign-in, push included.
      if (state.client && !wasDemoMode && !keepLocalData) await endPushForSignOut([state.client]);

      // From here on nothing may renew this slot's session; the cleanup
      // below reopens it once the credentials are gone.
      if (!wasDemoMode) closingSlots.add(slot);
      clearRefreshTimer(accountId ?? undefined);

      // Disconnect and null out the client BEFORE clearing stores so the
      // page doesn't fire data-loading effects with the stale client.
      const oldClient = state.client;
      set({ client: null });
      oldClient?.disconnect();
      if (oldClient && !wasDemoMode) forgetCalendarSubscriptions(oldClient);

      // Remove client from multi-account map
      if (accountId) {
        clients.delete(accountId);
        evictAccount(accountId);
        if (keepLocalData && !wasDemoMode) accountStore.requireSignIn(accountId);
        else accountStore.removeAccount(accountId);
        forgetPrincipals(accountId);
        if (!wasDemoMode) clearPluginStorageForAccount(accountId);
      }

      await useSettingsStore.getState().flushSync();
      useSettingsStore.getState().disableSync();

      clearKeystoreGrants();
      clearDesktopCertificateChoices({ account: accountId ?? undefined, last: useAccountStore.getState().accounts.length === 0 });
      clearDesktopCrashFiles();
      void authHooks.onAfterLogout.emit({
        accountId: accountId ?? 'all',
      });

      // Check if there are remaining accounts to switch to. Read the store
      // afresh: `accountStore` is the state from before removeAccount().
      // Prefer an account that is signed in here: one restored from the
      // account list backup (or otherwise not connected) has no client, and
      // picking it signs out every account left.
      const remainingAccounts = useAccountStore.getState().accounts.filter(
        (account) => account.id !== accountId && !account.awaitingSignIn && !accountRefusedByDesktopPolicy(account),
      );
      const nextAccount = wasDemoMode
        ? undefined
        : remainingAccounts.find((a) => clients.has(a.id)) ?? remainingAccounts[0];
      const droppedAccounts: AccountEntry[] = [];

      if (nextAccount) {
        // Switch to the next account - this is the one path that stays in-app
        clearAllStores();

        const nextClient = clients.get(nextAccount.id);
        if (nextClient) {
          const restored = restoreAccount(nextAccount.id);
          accountStore.setActiveAccount(nextAccount.id);

          // Without a snapshot the stores were cleared, and they load below.
          set({ ...signedInState(nextAccount, nextClient), ...identityFields() });

          if (!restored) {
            initializeFeatureStores(nextClient);
            nextClient.getIdentities().then((rawIds) => {
              const { identities, primaryIdentity } = loadIdentities(rawIds, nextAccount.username);
              set({ identities, primaryIdentity });
            }).catch((err) => debug.error('Failed to load identities after switch:', err));
          }

          // Sync was switched off for the signed-out account above; the
          // account staying signed in needs it back.
          resumeSettingsSync(set, nextAccount);

          // The provider session is left alone: visiting its logout page
          // would take the user away from the accounts still signed in
          // here, which may share that session. Revoking the token ends
          // Bulwark's grant.
          void clearSlotCredentials(slot, wasOAuth);
          return;
        }

        // Client not in memory. Trying to async-restore during logout caused
        // the original bug. An account signed in before this page load (the
        // one being signed out was added after an OAuth redirect or a reload
        // of the add-account page) was simply never restored here: reload,
        // and the usual restore picks it up.
        if (!nextAccount.hasError && !nextAccount.awaitingSignIn) {
          accountStore.setActiveAccount(nextAccount.id);
          set({ activeAccountId: nextAccount.id, serverUrl: nextAccount.serverUrl, username: nextAccount.username });
          await clearSlotCredentials(slot, wasOAuth);
          replaceWindowLocation(`${getPathPrefix()}/${getLocaleFromPath()}`);
          return;
        }

        // Its restore failed - sign out fully instead.
        // A full logout leaves no account behind: drop every remaining one
        // and clear its slot too. Left in place, its remembered session
        // would sign the next visitor of this browser straight back in.
        debug.error(`Cannot restore next account ${nextAccount.id}, performing full logout`);
        for (const remaining of useAccountStore.getState().accounts) {
          droppedAccounts.push(remaining);
          clearRefreshTimer(remaining.id);
          clients.get(remaining.id)?.disconnect();
          clients.delete(remaining.id);
          evictAccount(remaining.id);
          // Dropped by this sign-out, not signed out by anyone: their unsent
          // mail never passed a question, so it waits for their next sign-in.
          accountStore.requireSignIn(remaining.id);
        }
        clearDesktopCertificateChoices({ last: true });
      }

      // Full logout. The credentials are cleared before the page state:
      // once signed out, the pages' auth guards head for the login page and
      // would cut the cleanup short. Awaiting it also means the provider's
      // logout URL is known before navigating, and nothing is left to
      // resume the session when the browser comes back.
      const [endSessionUrl] = wasDemoMode ? [null] : await Promise.all([
        clearSlotCredentials(slot, wasOAuth, endProviderSession),
        ...droppedAccounts.map((dropped) => clearSlotCredentials(dropped.cookieSlot ?? 0, dropped.authMode === 'oauth')),
      ]);

      performFullLogout(set, { keepLocalStore: keepLocalData, activeAccountId: accountId });

      notifyParent('sso:logout');

      finishSignOut(endSessionUrl, userInitiated);
    },

    // Remove a specific (typically non-active) account: tear down its client,
    // drop it from the registry, and clear its per-slot cookies. If asked to
    // remove the active account, defer to logout() which handles switching
    // away or redirecting.

    removeAccount: (accountId: string, reason = 'explicit') => {
      if (accountId === get().activeAccountId) { void get().logout(); return; }
      const accountStore = useAccountStore.getState();
      const account = accountStore.getAccountById(accountId);
      if (!account) return;
      const slot = account.cookieSlot ?? 0;
      const wasOAuth = account.authMode === 'oauth';
      const client = clients.get(accountId);
      // The slot is closing from here on: a renewal in flight cannot bring the
      // session back.
      closingSlots.add(slot);
      clearRefreshTimer(accountId);
      if (client) forgetCalendarSubscriptions(client);
      // The login's push goes first: a client that disconnected has no account
      // id and no API left to reach the server with.
      const pushEnded = client && reason === 'explicit' ? endPushForSignOut([client]) : Promise.resolve();
      void pushEnded.finally(() => {
        try { client?.disconnect(); } catch { /* noop */ }
        return clearSlotCredentials(slot, wasOAuth);
      });
      clients.delete(accountId);
      evictAccount(accountId);
      forgetLoginRows(set, accountId, get().client);
      accountStore.removeAccount(accountId, reason);
      clearDesktopCertificateChoices({ account: accountId });
      forgetPrincipals(accountId);
      clearPluginStorageForAccount(accountId);
    },

    logoutAll: async (options) => {
      const userInitiated = options?.endProviderSession !== false;
      if (userInitiated && !(await passSignOutGates('all'))) return;
      const keepLocalData = options?.keepLocalData === true;
      // Before anything goes, while the accounts are still there to be named.
      if (options?.sessionLimit) {
        for (const account of useAccountStore.getState().accounts) noteRefusedLogin(account.id, true, 'session');
      }
      await beforeLogoutHooks('all', { keepLocalStore: keepLocalData, userInitiated });
      if (!get().isDemoMode && !keepLocalData) {
        // Each connected login first, on a budget that one unreachable server can
        // use up. What's left, and whoever had no connection, only needs the relay.
        await endPushForSignOut(clients.values());
        await Promise.race([
          import('@/lib/web-push').then((push) => push.dropAllWebPushRegistrations()).catch(() => undefined),
          new Promise<void>((resolve) => setTimeout(resolve, LOGOUT_HOOK_BUDGET_MS)),
        ]);
      }

      const accountStore = useAccountStore.getState();
      const allAccounts = [...accountStore.accounts];
      // `options` can be a click event when the action is wired straight to onClick.
      const endProviderSession = options?.endProviderSession !== false;
      const endSessionSlot = get().isDemoMode || !endProviderSession ? null : pickEndSessionSlot(allAccounts, get().activeAccountId);

      // Starts by marking every slot closing, so nothing renews a session
      // while the clients are torn down.
      const cleanup = clearAllCredentials(endSessionSlot);

      // The settings are reset below; save the last edits first.
      await useSettingsStore.getState().flushSync();

      // Disconnect all clients
      set({ client: null });
      for (const c of clients.values()) {
        c.disconnect();
      }
      clients.clear();
      clearAllRefreshTimers();
      evictAll();

      // Credentials are cleared before the page state - see logout().
      const endSessionUrl = await cleanup;

      const signedOutActiveId = get().activeAccountId;
      // Clear all accounts from registry
      for (const account of allAccounts) {
        if (keepLocalData && account.serverUrl !== DEMO_SERVER_URL) accountStore.requireSignIn(account.id);
        else accountStore.removeAccount(account.id, keepLocalData ? 'evicted' : 'explicit');
      }
      performFullLogout(set, { keepLocalStore: keepLocalData, activeAccountId: signedOutActiveId });

      clearKeystoreGrants();
      clearDesktopCertificateChoices({ last: true });
      clearDesktopCrashFiles();
      void authHooks.onAfterLogout.emit({
        accountId: 'all'
      });

      notifyParent('sso:logout');

      finishSignOut(endSessionUrl, true);
    },
  };
}
