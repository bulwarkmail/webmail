import type { JMAPClient } from '@/lib/jmap/client';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import {
  clearCalendarSubscriptions,
  readCalendarView,
  setCalendarViewAside,
} from '@/stores/calendar/persisted-cleanup';
import { useSettingsStore } from '@/stores/settings-store';
import { useAccountStore, type AccountEntry } from '@/stores/account-store';
import { debug } from '@/lib/debug';
import { IS_LITE } from '@/lib/lite';
import { flushComposers } from '@/lib/compose-flush-registry';
import { replaceWindowLocation, getPathPrefix, getLocaleFromPath } from '@/lib/browser-navigation';
import { clearDesktopCertificateChoices, clearDesktopCrashFiles, clearKeystoreGrants } from '@/lib/desktop/keystore-grants';
import { notifyParent } from '@/lib/iframe-bridge';
import { restoreAccount, clearAllStores, evictAccount, evictAll, forgetRegisteredLogins } from '@/lib/account-state-manager';
import { forgetAllPreferredIdentities, forgetPreferredIdentityOfAccount } from '@/stores/identity-preference';
import { accountRefusedByDesktopPolicy } from '@/lib/desktop/refused-accounts';
import { clearAllPluginStorage, clearPluginStorageForAccount } from '@/lib/plugin-sandbox/storage-scope';
import { broadcastSignOut, passSignOutGates, purgeSignedOutData, runBeforeSignOut, type SignOutCleanupOptions } from '@/lib/sign-out-cleanup';
import { forgetPrincipals } from '@/lib/delegation/known-principals';
import { forgetLoginLeftovers, forgetSignedOutCopies } from '@/lib/login-leftovers';
import { scrubWorkerPushStateFor } from '@/lib/pwa-notify/worker-state';
import { useSearchHistoryStore } from '@/stores/search-history-store';
import { useCalendarNotificationStore } from '@/stores/calendar-notification-store';
import { authHooks } from '@/lib/plugin-hooks';
import { forgetStoreOwners, readEnabled, readEvicted, storeHasWaiting } from '@/lib/offline/state';
import type { AuthState, AuthSet, AuthGet, LogoutOptions, LogoutReason } from './types';
import { closingSlots, clearReleasedSlots, clearSlotCredentials, clearAllCredentials, shouldEndProviderSession, pickEndSessionSlot } from './slot-credentials';
import { clients } from './connected-clients';
import { noteRefusedLogin } from './client-events';
import { forgetLoginRows, forgetCalendarSubscriptions } from './account-eviction';
import { resumeSettingsSync, identityFields } from './identities';
import { finishSignOut } from './login-redirect';
import { clearRefreshTimer, clearAllRefreshTimers } from './refresh-schedule';
import { initializeFeatureStores, signedInState } from './session-activation';
import { recordedSlots, releaseSlots } from './session-ownership';
import { DEMO_SERVER_URL } from './demo-session';

/** Signing out of one account or of all. */

function logoutParentPayload(options: LogoutOptions | undefined, defaultToUser: boolean): Record<string, unknown> {
  const reason: LogoutReason | undefined =
    options?.reason === 'idle' || options?.reason === 'max' || options?.reason === 'user'
      ? options.reason
      : defaultToUser ? 'user' : undefined;
  if (!reason) return {};
  return options?.draftsUnsaved === true ? { reason, draftsUnsaved: true } : { reason };
}

function performFullLogout(set: AuthSet, options: SignOutCleanupOptions & { activeAccountId?: string | null } = {}): void {
  // A session that ran out comes back with the next sign-in, mostly to the
  // same account: its calendar view waits for it (#1790).
  const keptCalendarView = options.keepLocalStore && options.activeAccountId ? readCalendarView(options.activeAccountId) : null;
  useSettingsStore.getState().disableSync();
  // With settings sync on, the local settings and templates are a copy of the
  // signed-out account's server file. Left in place, the next account to sign
  // in here would show them and push them to its own file (#1185).
  useSettingsStore.getState().forgetSyncedSettings();
  // Nothing of the signed-out account's default sender stays in this browser.
  forgetAllPreferredIdentities();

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
  clearCalendarSubscriptions();
  useSearchHistoryStore.getState().clearRecentSearches();
  useCalendarNotificationStore.getState().clearAll();
  // Plugin settings of an account that is still listed, or whose mail waits here, wait for its next sign-in.
  const waiting = [...useAccountStore.getState().accounts.map((account) => account.id), ...Object.keys(readEvicted())];
  clearAllPluginStorage((account) => waiting.includes(account));

  // Remove persisted state AFTER the final set() so the persist middleware
  // doesn't re-write stale values.
  try { localStorage.removeItem('auth-storage'); } catch { /* noop */ }
  useAccountStore.setState({ activeAccountId: null });
  if (useAccountStore.getState().accounts.length === 0) {
    try { localStorage.removeItem('account-registry'); } catch { /* noop */ }
  }
  // A dropped account's data outlives anyone else's sign-out. The account that
  // signed out takes its own along when it leaves the registry.
  purgeSignedOutData({ keepLocalStore: options.keepLocalStore || storeHasWaiting(), keepPushKeys: options.keepPushKeys });
  // An address with nothing kept for it, and not listed for a sign-in, has no reason to stay.
  const enabled = readEnabled();
  forgetStoreOwners((account) => !enabled.includes(account) && !useAccountStore.getState().getAccountById(account));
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

/** Scrubs the leaving login's entries from the worker's push cache before any network wait. */
function scrubWorkerPushStateOnSignOut(accountId: string, account: AccountEntry | null | undefined): Promise<void> {
  if (!account) return Promise.resolve();
  const staying = useAccountStore.getState().accounts.filter((entry) => entry.id !== accountId && !entry.awaitingSignIn);
  return scrubWorkerPushStateFor({
    account: accountId,
    leaving: { username: account.username, serverUrl: account.serverUrl },
    staying,
  }).catch(() => undefined);
}

/** Within the sign-out's budget: an unreachable server doesn't hold it up. */
function endPushForSignOut(signingOut: Iterable<{ client?: IJMAPClient | null; loginId?: string | null }>): Promise<void> {
  return Promise.race([
    (async () => {
      const push = await import('@/lib/web-push');
      await Promise.all([...signingOut].map(async ({ client, loginId }) => {
        if (client) {
          if (loginId) await push.endWebPushForSignOut(client, loginId);
          else await push.endWebPushForSignOut(client);
        } else if (loginId) {
          await push.dropWebPushRegistrationForLogin?.(loginId);
        }
      }));
    })().catch(() => undefined),
    new Promise<void>((resolve) => setTimeout(resolve, LOGOUT_HOOK_BUDGET_MS)),
  ]);
}

/** For what was typed while the sign-out waited: until the login goes, it can still be saved. */
const LAST_SAVE_MS = 1500;

function beforeLogoutHooks(accountId: string, options: SignOutCleanupOptions = {}): Promise<void> {
  return Promise.race([
    Promise.all([authHooks.onBeforeLogout.emit({ accountId }), runBeforeSignOut(accountId, options)]).then(() => {}),
    new Promise<void>((resolve) => setTimeout(resolve, LOGOUT_HOOK_BUDGET_MS)),
  ]);
}

/**
 * The signed-out login's client and entry go: its renewals stop, its client
 * disconnects (out of the store first, so the page fires no loads with it)
 * and its entry leaves the registry, or waits for a new sign-in when its
 * local data stays.
 */
function letGoOfActiveLogin(
  set: AuthSet,
  client: IJMAPClient | null,
  accountId: string | null,
  { demo, keepLocalData }: { demo: boolean; keepLocalData: boolean },
): void {
  clearRefreshTimer(accountId ?? undefined);
  set({ client: null });
  client?.disconnect();
  if (client && !demo) forgetCalendarSubscriptions(client);
  if (!accountId) return;
  clients.delete(accountId);
  evictAccount(accountId);
  forgetRegisteredLogins(accountId);
  if (keepLocalData && !demo) useAccountStore.getState().requireSignIn(accountId);
  else useAccountStore.getState().removeAccount(accountId);
  forgetPrincipals(accountId);
  if (!demo) clearPluginStorageForAccount(accountId, { keepSettings: keepLocalData });
  if (!keepLocalData) {
    forgetLoginLeftovers(accountId);
    forgetSignedOutCopies(accountId);
  }
}

/** Sign-out of one account with another still connected: that one is shown instead. */
function showNextAccount(set: AuthSet, get: AuthGet, nextAccount: AccountEntry, nextClient: JMAPClient): void {
  const restored = restoreAccount(nextAccount.id, nextClient);
  useAccountStore.getState().setActiveAccount(nextAccount.id);

  // Without a snapshot the stores were cleared, and they load below.
  set({ ...signedInState(nextAccount, nextClient), ...identityFields() });

  if (!restored) initializeFeatureStores(nextClient);
  // A snapshot taken before the addresses had loaded holds none.
  const identitiesLoaded = get().identities.length === 0 ? get().refreshIdentities() : undefined;

  // Sync was switched off for the signed-out account; the account staying
  // signed in needs it back.
  void resumeSettingsSync(set, nextAccount, identitiesLoaded);
}

/**
 * A full logout leaves no account behind: every remaining one is dropped,
 * and its slot cleared by the caller. Left in place, its remembered session
 * would sign the next visitor of this browser straight back in.
 */
function dropRemainingAccounts(): AccountEntry[] {
  const dropped: AccountEntry[] = [];
  for (const remaining of useAccountStore.getState().accounts) {
    dropped.push(remaining);
    clearRefreshTimer(remaining.id);
    clients.get(remaining.id)?.disconnect();
    clients.delete(remaining.id);
    evictAccount(remaining.id);
    // Dropped by this sign-out, not signed out by anyone: their unsent
    // mail never passed a question, so it waits for their next sign-in.
    useAccountStore.getState().requireSignIn(remaining.id);
  }
  clearDesktopCertificateChoices({ last: true });
  return dropped;
}

export function signOutActions(set: AuthSet, get: AuthGet): Pick<AuthState, 'logout' | 'removeAccount' | 'logoutAll'> {
  return {
    logout: async (options) => {
      const state = get();
      const wasDemoMode = state.isDemoMode;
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

      // Scrub the leaving login's entries from the worker cache before any
      // network wait (hooks or push unsubscribe) so a hanging server or relay
      // cannot leave its address behind.
      if (accountId && !wasDemoMode && !keepLocalData) {
        await scrubWorkerPushStateOnSignOut(accountId, account);
      }

      await beforeLogoutHooks(accountId ?? 'all', { keepLocalStore: keepLocalData, userInitiated });
      // A session that only ran out comes back with the next sign-in, push included.
      if ((state.client || accountId) && !wasDemoMode && !keepLocalData && !options?.deferBrowserPush) {
        await endPushForSignOut([{ client: state.client, loginId: accountId }]);
      } else if (state.client && !wasDemoMode && !keepLocalData && options?.deferBrowserPush) {
        await endPushForSignOut([{ client: state.client, loginId: accountId }]);
      }
      if (userInitiated) await flushComposers(LAST_SAVE_MS);

      // From here on nothing may renew this slot's session; the cleanup
      // below reopens it once the credentials are gone.
      const released = account && !wasDemoMode ? releaseSlots(account, { evicted: keepLocalData }) : [slot];
      if (!wasDemoMode) for (const closing of released) closingSlots.add(closing);
      const clearReleased = async () => { await (account ? clearReleasedSlots(account, released) : clearSlotCredentials(slot)); };
      letGoOfActiveLogin(set, state.client, accountId, { demo: wasDemoMode, keepLocalData });

      await useSettingsStore.getState().flushSync();
      useSettingsStore.getState().disableSync();
      if (accountId) forgetPreferredIdentityOfAccount(accountId);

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
          showNextAccount(set, get, nextAccount, nextClient);
          // The provider session is left alone: visiting its logout page
          // would take the user away from the accounts still signed in
          // here, which may share that session. Revoking the token ends
          // Bulwark's grant.
          void clearReleased();
          return;
        }

        // Client not in memory. Trying to async-restore during logout caused
        // the original bug. An account signed in before this page load (the
        // one being signed out was added after an OAuth redirect or a reload
        // of the add-account page) was simply never restored here: reload,
        // and the usual restore picks it up.
        if (!nextAccount.hasError) {
          accountStore.setActiveAccount(nextAccount.id);
          set({ activeAccountId: nextAccount.id, serverUrl: nextAccount.serverUrl, username: nextAccount.username });
          await clearReleased();
          replaceWindowLocation(`${getPathPrefix()}/${getLocaleFromPath()}`);
          return;
        }

        // Its restore failed - sign out fully instead.
        debug.error(`Cannot restore next account ${nextAccount.id}, performing full logout`);
        droppedAccounts.push(...dropRemainingAccounts());
      }

      if (!wasDemoMode && !keepLocalData && !options?.deferBrowserPush) {
        if (clients.size > 0) {
          await endPushForSignOut([...clients.entries()].map(([loginId, client]) => ({ client, loginId })));
        }
        await Promise.race([
          import('@/lib/web-push').then((push) => push.dropAllWebPushRegistrations()).catch(() => undefined),
          new Promise<void>((resolve) => setTimeout(resolve, LOGOUT_HOOK_BUDGET_MS)),
        ]);
      }

      // Full logout. The credentials are cleared before the page state:
      // once signed out, the pages' auth guards head for the login page and
      // would cut the cleanup short. Awaiting it also means the provider's
      // logout URL is known before navigating, and nothing is left to
      // resume the session when the browser comes back. With nobody left
      // signed in, that is every slot the browser has cookies for, also one
      // this list doesn't know of: every tab signs out.
      const endingSlot = released[0] ?? slot;
      let endSessionUrl: string | null = null;
      if (IS_LITE && !wasDemoMode) {
        const slots = new Set([slot, ...released, ...droppedAccounts.map((dropped) => dropped.cookieSlot), ...recordedSlots()]);
        await Promise.all([...slots].map((each) => clearSlotCredentials(each)));
      } else if (!wasDemoMode) {
        endSessionUrl = await clearAllCredentials(endProviderSession && state.authMode === 'oauth' ? endingSlot : null);
      }

      performFullLogout(set, { keepLocalStore: keepLocalData, keepPushKeys: options?.deferBrowserPush, activeAccountId: accountId });

      notifyParent('sso:logout', logoutParentPayload(options, userInitiated));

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
      const client = clients.get(accountId);
      // The slot is closing from here on: a renewal in flight cannot bring the
      // session back.
      const released = releaseSlots(account, { evicted: reason === 'evicted' });
      for (const slot of released) closingSlots.add(slot);
      clearRefreshTimer(accountId);
      if (client) forgetCalendarSubscriptions(client);
      // The login's worker cache and push go first: local cache cleanup runs
      // before any network wait, and push needs the client before disconnect.
      const pushEnded = reason === 'explicit'
        ? scrubWorkerPushStateOnSignOut(accountId, account).then(() => endPushForSignOut([{ client, loginId: accountId }]))
        : Promise.resolve();
      void pushEnded.finally(() => {
        try { client?.disconnect(); } catch { /* noop */ }
        return clearReleasedSlots(account, released);
      });
      clients.delete(accountId);
      evictAccount(accountId);
      forgetLoginRows(set, accountId, get().client);
      accountStore.removeAccount(accountId, reason);
      forgetPreferredIdentityOfAccount(accountId);
      clearDesktopCertificateChoices({ account: accountId });
      forgetPrincipals(accountId);
      clearPluginStorageForAccount(accountId, { keepSettings: reason === 'evicted' && !account.impersonated });
      if (reason !== 'evicted') {
        forgetLoginLeftovers(accountId);
        forgetSignedOutCopies(accountId);
      }
    },

    logoutAll: async (options) => {
      // `options` can be a click event when the action is wired straight to onClick.
      const userInitiated = options?.endProviderSession !== false;
      const isSessionLimit = options?.sessionLimit === true;
      if (userInitiated && !(await passSignOutGates('all'))) return;
      const keepLocalData = options?.keepLocalData === true;
      // Before anything goes, while the accounts are still there to be named.
      if (isSessionLimit) {
        for (const account of useAccountStore.getState().accounts) noteRefusedLogin(account.id, true, 'session');
      }
      await beforeLogoutHooks('all', { keepLocalStore: keepLocalData, userInitiated });
      if (!get().isDemoMode && !keepLocalData) {
        // Each connected login first, on a budget that one unreachable server can
        // use up. What's left, and whoever had no connection, only needs the relay.
        await endPushForSignOut([...clients.entries()].map(([loginId, client]) => ({ client, loginId })));
        if (!options?.deferBrowserPush) {
          await Promise.race([
            import('@/lib/web-push').then((push) => push.dropAllWebPushRegistrations()).catch(() => undefined),
            new Promise<void>((resolve) => setTimeout(resolve, LOGOUT_HOOK_BUDGET_MS)),
          ]);
        }
      }

      if (userInitiated) await flushComposers(LAST_SAVE_MS);

      const accountStore = useAccountStore.getState();
      const allAccounts = [...accountStore.accounts];
      const endSessionSlot = get().isDemoMode || !userInitiated ? null : pickEndSessionSlot(allAccounts, get().activeAccountId);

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
      performFullLogout(set, { keepLocalStore: keepLocalData, keepPushKeys: options?.deferBrowserPush, activeAccountId: signedOutActiveId });

      clearKeystoreGrants();
      clearDesktopCertificateChoices({ last: true });
      clearDesktopCrashFiles();
      void authHooks.onAfterLogout.emit({
        accountId: 'all'
      });

      notifyParent('sso:logout', logoutParentPayload(options, !isSessionLimit));

      finishSignOut(endSessionUrl, !(isSessionLimit && options?.reason === 'max'));
    },
  };
}
