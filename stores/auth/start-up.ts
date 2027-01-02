import { JMAPClient } from '@/lib/jmap/client';
import { RateLimitError } from '@/lib/jmap/core/errors';
import { useAccountStore, type AccountEntry } from '@/stores/account-store';
import { debug } from '@/lib/debug';
import { apiFetch } from '@/lib/browser-navigation';
import { getDesktopBridge } from '@/lib/desktop/bridge';
import { clearAllStores, evictAccount } from '@/lib/account-state-manager';
import { accountRefusedByDesktopPolicy } from '@/lib/desktop/refused-accounts';
import { finishSignOut, unfinishedSlots } from '@/lib/auth/unfinished-sign-out';
import { isAppLockOn } from '@/lib/app-lock/state';
import { IS_LITE } from '@/lib/lite';
import type { ForcedSignOutKind } from '@/lib/offline/credentials-rejected';
import { wipeWorkWaiting } from '@/lib/devices/wipe-state';
import { useOfflineStore } from '@/lib/offline/state';
import type { AuthState, AuthSet, AuthGet } from './types';
import { TransientAuthError, endsSession, isTransientAuthError, forcedSignOutOf } from './login-errors';
import { closingSlots, keepsUntickedSignIn, slotCookieGone, clearReleasedSlots, readSlotCredential } from './slot-credentials';
import { refusedAtConnect, holdClient, clients } from './connected-clients';
import { noteRefusedLogin } from './client-events';
import { forgetLoginRows, requireAccountSignIn } from './account-eviction';
import { syncAccountDisplayName, loadIdentities, resumeSettingsSync, applyPreferredIdentity, reconcilePreferredIdentity } from './identities';
import { forgetPreferredIdentityOfAccount } from '@/stores/identity-preference';
import { saveRedirectAfterLogin, markSessionExpired, leaveForRefusedServer } from './login-redirect';
import { recordPermanentRefreshFailure } from './refresh-schedule';
import { notifySignInAgain } from './token-refresh';
import { connectSlotClient, slotRestoreFailure, startOfflineClient, startLocalCopyClient, withoutLocalCopy } from './slot-restore';
import { signedInState, initializeFeatureStores, getClientRateLimitState } from './session-activation';
import { DEMO_SERVER_URL } from './demo-session';
import { releaseSlots } from './session-ownership';
import { settleInPool } from '@/lib/settle-in-pool';

/* Restoring every remembered login when the app starts. */

/** Logins restored at once after the one on screen: enough to overlap round trips, few enough not to crowd the server. */
const RESTORE_CONCURRENCY = 4;

/** Nobody is signed in: what a start-up that restored no login leaves. */
const SIGNED_OUT: Partial<AuthState> = {
  isAuthenticated: false,
  isLoading: false,
  isRateLimited: false,
  rateLimitUntil: null,
  client: null,
  serverUrl: null,
  username: null,
  authMode: 'basic',
  rememberMe: false,
  accessToken: null,
  tokenExpiresAt: null,
  activeAccountId: null,
};

/**
 * How the restores went, for what the login page says when none of them
 * came back.
 */
interface RestoreTally {
  /** Signed in without "Remember me", and ended on purpose. */
  forgotten: number;
  /** Refused by the server. */
  expired: boolean;
}

/**
 * Orphan-cookie adoption - when no accounts are registered but a
 * basic-auth session cookie is present (set by /api/auth/impersonate
 * or by another server-side hand-off), promote it into the account
 * registry so the normal restoration path picks it up. Without this
 * the cookies sit unused and the SPA bounces to the login screen.
 */
async function adoptHandedOverSession(): Promise<void> {
  try {
    const restore = await apiFetch('/api/auth/session', { method: 'PUT' });
    if (!restore.ok) return;
    const data = await restore.json();
    if (!(data?.serverUrl && data?.username && (data?.password || data?.token))) return;
    // Stalwart master-user impersonation uses "target%master" as
    // the auth username. The full string must be preserved for
    // JMAP auth, but the user-facing display (avatar, switcher,
    // sign-out copy) should only show the target mailbox.
    const fullUsername: string = data.username;
    const displayMailbox = fullUsername.includes('%')
      ? fullUsername.split('%', 1)[0]
      : fullUsername;
    useAccountStore.getState().addAccount({
      label: displayMailbox,
      serverUrl: data.serverUrl,
      username: fullUsername,
      authMode: data.token ? 'token' : 'basic',
      rememberMe: true,
      displayName: displayMailbox,
      email: displayMailbox,
      lastLoginAt: Date.now(),
      isConnected: false,
      hasError: false,
      isDefault: true,
    });
  } catch (err) {
    debug.error('Orphan session cookie adoption failed:', err);
  }
}

/**
 * Accounts signed in without "Remember me": a reload (or, when the admin
 * keeps them until the browser closes, a new start of the browser) ends
 * them on purpose, so it is not reported as an expired session.
 */
function forgetUnrememberedLogin(account: AccountEntry, tally: RestoreTally): void {
  tally.forgotten += 1;
  evictAccount(account.id);
  const released = releaseSlots(account, { evicted: true });
  // The user's choice on what may be a shared computer: its local data goes too.
  // Not when the app lock is on: its reload ended this page, not the session, so
  // the mail and the outbox wait for the next sign-in.
  const keepForLock = isAppLockOn();
  useAccountStore.getState().removeAccount(account.id, keepForLock ? 'evicted' : 'explicit');
  forgetPreferredIdentityOfAccount(account.id);
  if (!keepForLock) {
    void import('@/lib/web-push').then((push) => push.dropWebPushRegistrationForLogin?.(account.id)).catch(() => undefined);
  }
  if (account.authMode === 'oauth') void clearReleasedSlots(account, released);
}

/**
 * Restore one account: decrypt the stored credential/token, connect,
 * and sync the passthrough auth context. The context write never
 * throws and doesn't depend on the connect result, so its round trip
 * overlaps the connect instead of running after it.
 */
async function restoreLogin(set: AuthSet, get: AuthGet, account: AccountEntry, tally: RestoreTally): Promise<void> {
  const accountStore = useAccountStore.getState();
  if (clients.has(account.id)) return; // Already connected
  // Restored from the account list backup: listed until signed in.
  if (account.awaitingSignIn) return;

  // A password or access token login without rememberMe leaves
  // nothing to restore - the user logged in without persisting
  // credentials. Evict silently so the login screen is shown without
  // flagging a fake error. (Lite keeps a tab-scoped session either
  // way; a missing one surfaces as a 401 from fetchSlotSession below
  // and evicts too.) A password + TOTP login runs on tokens, but
  // without rememberMe it ends the same way: its refresh token goes.
  // So does a provider sign-in made with the box left unticked.
  // When the admin keeps unticked sign-ins until the browser closes
  // (BROWSER_SESSION_SIGN_IN), they restore from their session
  // cookies below instead, and go the same silent way once the
  // browser has dropped them.
  if (!account.rememberMe && !IS_LITE && !(await keepsUntickedSignIn())) {
    forgetUnrememberedLogin(account, tally);
    return;
  }

  try {
    const read = await readSlotCredential(account);
    if (read.credential) {
      const client = await connectSlotClient(set, get, account, read.credential);
      const { session } = read.credential;
      accountStore.updateAccount(account.id, session
        ? { isConnected: true, hasError: false, impersonated: session.impersonated === true }
        : { isConnected: true, hasError: false });
      void syncAccountDisplayName(account.id, client);
    } else if (!account.rememberMe && !IS_LITE && await slotCookieGone(read.answer)) {
      forgetUnrememberedLogin(account, tally);
    } else {
      const { status } = read.answer;
      // Only renewals count toward giving up after repeated
      // 500/502 answers; one that reaches the cap evicts the
      // account like a rejection (#972).
      const givesUp = account.authMode === 'oauth' && status >= 500 && recordPermanentRefreshFailure(status, account.id);
      if (!givesUp && !(await endsSession(read.answer))) throw new TransientAuthError(slotRestoreFailure(account), status);
      if (givesUp) notifySignInAgain();
      const reason = account.authMode === 'oauth' ? 'Token refresh failed' : 'Session cookie missing';
      throw Object.assign(new Error(`${reason}: ${status}`), { forced: await forcedSignOutOf(read.answer) });
    }
  } catch (err) {
    debug.error(`Failed to restore account ${account.id}:`, err);
    if (err instanceof RateLimitError) {
      accountStore.updateAccount(account.id, {
        isConnected: false,
        hasError: true,
        errorMessage: 'Temporarily rate limited by server',
      });
      return;
    }
    // Outage or offline - keep the account (and its cookies) so the
    // session resumes once the server is reachable again. Same
    // treatment as the rate-limit case above; only a definitive
    // rejection below evicts.
    if (isTransientAuthError(err)) {
      // Signed out while the request hung, which breaks it off: the kept
      // copy must not bring the login back.
      const signedOut = () => {
        const current = accountStore.getAccountById(account.id);
        return !current || !!current.awaitingSignIn || closingSlots.has(current.cookieSlot);
      };
      if (signedOut()) return;
      // Offline mode (#523): with this account's mail kept on the
      // device, start from it. The client answers from the device
      // only; a reload once the server is back signs in as usual.
      const offlineClient = await startOfflineClient(account.id, account.serverUrl, account.username);
      if (signedOut()) {
        offlineClient?.disconnect();
        return;
      }
      if (offlineClient) {
        holdClient(account.id, offlineClient);
        accountStore.updateAccount(account.id, { isConnected: true, hasError: false });
        return;
      }
      accountStore.updateAccount(account.id, {
        isConnected: false,
        hasError: true,
        errorMessage: 'Server unreachable',
      });
      return;
    }
    // Remove unrestorable accounts so the user is prompted to log in
    // again rather than seeing a stale error entry forever. Its
    // refresh token goes with it: nothing would use or revoke it. Its
    // local data waits.
    const { forced } = err as { forced?: ForcedSignOutKind | null };
    if (forced) noteRefusedLogin(account.id, true, forced);
    else if (refusedAtConnect.has(account.id)) noteRefusedLogin(account.id, false);
    refusedAtConnect.delete(account.id);
    tally.expired = true;
    await requireAccountSignIn(account.id, get().client);
  }
}

/**
 * The real connect behind a local copy on screen. No reload and no
 * loading state: the client in the store changes and the pages
 * refetch from the server. A refused account goes through the usual
 * restore path, an unreachable server keeps the local copy.
 *
 * `settingsLoaded` is the settings load that began with the local copy. It
 * went out with the access token the slot held from last time, which the
 * server may have stopped taking; then the settings are asked for again with
 * the renewed login.
 */
async function swapInRealClient(set: AuthSet, get: AuthGet, entry: AccountEntry, local: JMAPClient, tally: RestoreTally, settingsLoaded: Promise<boolean>): Promise<void> {
  clients.delete(entry.id);
  await restoreLogin(set, get, entry, tally);
  const real = clients.get(entry.id);
  if (!real) {
    const retained = useAccountStore.getState().getAccountById(entry.id);
    if (retained && !retained.awaitingSignIn) {
      holdClient(entry.id, local);
      // A 5xx or a rate limit, with the server up otherwise. The app stays
      // on the local copy, and says so, and leaves it when the server answers.
      void import('@/lib/offline/offline-mode').then((offline) => offline.markStartedOffline()).catch(() => {});
      return;
    }
    if (get().activeAccountId !== entry.id) return;
    // Refused, and evicted by the restore. Whoever is left, or the login page.
    local.disconnect();
    clearAllStores();
    markSessionExpired();
    set({ client: null, isAuthenticated: false, activeAccountId: null });
    if (useAccountStore.getState().accounts.length > 0) await get().checkAuth();
    else markSessionExpired();
    return;
  }
  if (get().activeAccountId !== entry.id) return;
  initializeFeatureStores(real);
  set({ client: real, ...getClientRateLimitState(real), connectionLost: false, error: null });
  // The local copy may have had none yet, and the server's are newer.
  const identitiesLoaded = real.getIdentities()
    .then((raw) => {
      if (get().client !== real) return;
      const { identities, primaryIdentity } = loadIdentities(raw, entry.username, entry.id);
      set({ identities, primaryIdentity });
      applyPreferredIdentity(set, entry.id);
    })
    .catch((err) => debug.error('Failed to load identities after the local copy:', err));
  if (get().client === real) {
    if (!(await settingsLoaded)) void resumeSettingsSync(set, entry, identitiesLoaded, real);
    else void reconcilePreferredIdentity(set, entry, real, identitiesLoaded);
  }
}

/**
 * A few at a time rather than one after the other: with many logins
 * the serial walk left the last of them - and with it a complete
 * unified inbox - waiting on every other login's round trips. Each
 * restore handles its own failures, so one slow or broken login
 * holds up only its own slot.
 */
async function restoreInParallel(set: AuthSet, get: AuthGet, accounts: AccountEntry[], tally: RestoreTally): Promise<void> {
  await settleInPool(accounts, RESTORE_CONCURRENCY, (account) => restoreLogin(set, get, account, tally));
}

/**
 * The stores were filled at load with what the account shown last had on
 * screen. When the start goes on with another one, they are emptied first, as
 * for an account switch: ids repeat across accounts, so a row left over would
 * open another message.
 */
function clearStoresOfOtherAccount(get: AuthGet, accountId: string): void {
  const shownAccountId = get().activeAccountId;
  if (shownAccountId && shownAccountId !== accountId) clearAllStores();
}

/**
 * Make a restored account the active one. Its identities load in the
 * background; the returned promise settles once they are in.
 */
function showRestoredAccount(set: AuthSet, get: AuthGet, account: AccountEntry, client: JMAPClient): Promise<void> {
  clearStoresOfOtherAccount(get, account.id);
  useAccountStore.getState().setActiveAccount(account.id);
  initializeFeatureStores(client);

  // Identities only feed the composer's From picker and the settings
  // pages - not the mail list. Load them in the background instead of
  // spending a serial round trip before the UI unblocks.
  const identitiesLoaded = client.getIdentities()
    .then((raw) => {
      // Another account, or the real client in place of the local copy, took
      // over meanwhile, and asks for itself.
      if (get().client !== client) return;
      const { identities, primaryIdentity } = loadIdentities(raw, account.username, account.id);
      set({ identities, primaryIdentity });
    })
    .catch((err) => debug.error('Failed to load identities during restore:', err));

  set(signedInState(account, client));
  return identitiesLoaded;
}

/** Restore every registered account, and make the one the UI shows first active. */
async function restoreRegisteredLogins(set: AuthSet, get: AuthGet, accounts: AccountEntry[]): Promise<void> {
  const accountStore = useAccountStore.getState();
  // Determine which account to activate first
  const defaultAccount = accountStore.getDefaultAccount();
  const usable = (id: string | null | undefined) => (id && accounts.some((account) => account.id === id) ? id : null);
  const activeId = usable(get().activeAccountId);
  const targetId = activeId || usable(defaultAccount?.id) || accounts[0].id;
  const tally: RestoreTally = { forgotten: 0, expired: false };

  // Restore the account the UI will show first, so time-to-inbox pays
  // for one account's round trips, not every registered account's. The
  // rest connect in the background once the target is up; the revision
  // bump re-runs per-client effects (push binding) over the full set.
  const targetEntry = accounts.find((account) => account.id === targetId);
  const otherAccounts = accounts.filter((account) => account.id !== targetId);
  // With the local store on, the local copy shows at once and the real
  // connect takes over when it's done (swapInRealClient).
  const localCopy = targetEntry && !targetEntry.awaitingSignIn && targetEntry.rememberMe
    ? await startLocalCopyClient(targetEntry.id, targetEntry.serverUrl, targetEntry.username)
    : null;
  if (localCopy && targetEntry) {
    holdClient(targetEntry.id, localCopy);
    accountStore.updateAccount(targetEntry.id, { isConnected: true, hasError: false });
  } else if (targetEntry) {
    await restoreLogin(set, get, targetEntry, tally);
  }

  if (clients.has(targetId)) {
    if (otherAccounts.length > 0) {
      set({ restoringAccounts: true });
      void restoreInParallel(set, get, otherAccounts, tally).then(() => {
        set((state) => ({ connectedAccountsRevision: state.connectedAccountsRevision + 1, restoringAccounts: false }));
      });
    }
  } else {
    // Target didn't restore - the fallback below needs the other
    // accounts connected before it can pick one, so wait for them.
    await restoreInParallel(set, get, otherAccounts, tally);
  }

  const targetClient = clients.get(targetId);
  const targetAccount = accountStore.getAccountById(targetId);
  if (targetClient && targetAccount) {
    const identitiesLoaded = showRestoredAccount(set, get, targetAccount, targetClient);
    const settingsLoaded = resumeSettingsSync(set, targetAccount, identitiesLoaded, targetClient);
    if (localCopy && targetEntry) void swapInRealClient(set, get, targetEntry, localCopy, tally, settingsLoaded);
    return;
  }

  // If target didn't connect, try any connected account
  for (const [id, client] of clients.entries()) {
    const acc = accountStore.getAccountById(id);
    if (acc) {
      clearStoresOfOtherAccount(get, id);
      accountStore.setActiveAccount(id);
      const { identities, primaryIdentity } = loadIdentities(await client.getIdentities(), acc.username, id);
      initializeFeatureStores(client);

      set({ ...signedInState(acc, client), identities, primaryIdentity });
      void resumeSettingsSync(set, acc, undefined, client);
      return;
    }
  }

  // No accounts could be restored. Accounts restored from the account
  // list backup were never signed in here, so they say nothing about
  // the connection.
  if (accounts.some((account) => {
    const entry = accountStore.getAccountById(account.id);
    return entry && !entry.awaitingSignIn;
  })) {
    set({
      isAuthenticated: false,
      isLoading: false,
      isRateLimited: false,
      rateLimitUntil: null,
      client: null,
      error: 'connection_failed',
    });
    return;
  }

  if (tally.forgotten === accounts.length) saveRedirectAfterLogin();
  else if (tally.expired) markSessionExpired();
  set(SIGNED_OUT);
}

/**
 * Signed in, with no account in the registry: a session kept by a build
 * before the registry (1.3.9). Upgrades start at 1.10.0, so it is not
 * converted: the user signs in again.
 */
function endUnregisteredSession(set: AuthSet, get: AuthGet): void {
  const state = get();
  if (state.isAuthenticated && !state.client) {
    markSessionExpired();
    set(SIGNED_OUT);
  }
  set({ isLoading: false });
}

async function runCheckAuth(set: AuthSet, get: AuthGet): Promise<void> {
  // An account on a server the device's OS policy refuses stays stored, with its
  // cookies and local data, and stays out of everything until it's allowed again.
  const everyAccount = useAccountStore.getState().accounts;
  let accounts = everyAccount.filter((account) => !accountRefusedByDesktopPolicy(account));
  if (everyAccount.length > 0 && accounts.length === 0) {
    set({ isLoading: false, isAuthenticated: false, client: null, activeAccountId: null });
    if (typeof window !== 'undefined' && !window.location.pathname.includes('/login')) leaveForRefusedServer();
    return;
  }

  // If every account is a demo account, re-initialize demo mode
  // instead of trying to restore a server session (which doesn't exist).
  if (accounts.length > 0 && accounts.every((a) => a.serverUrl === DEMO_SERVER_URL)) {
    await get().loginDemo();
    return;
  }

  // A sign-out that isn't finished comes before any restore. An account still
  // listed in one of its slots was signed out: a tab closed at that moment
  // leaves it, and a sign-in since would have taken its slot out of the note.
  const signedOut = IS_LITE ? [] : unfinishedSlots();
  if (signedOut.length > 0) {
    await finishSignOut();
    for (const account of everyAccount) {
      if (!account.awaitingSignIn && signedOut.includes(account.cookieSlot)) useAccountStore.getState().requireSignIn(account.id);
    }
    accounts = useAccountStore.getState().accounts.filter((account) => !accountRefusedByDesktopPolicy(account));
  }

  // (Not in Lite: nothing hands sessions over server-side.) Not while the slot
  // belongs to an unfinished sign-out: this would sign that login back in.
  if (accounts.length === 0 && !IS_LITE && !unfinishedSlots().includes(0)) {
    await adoptHandedOverSession();
    accounts = useAccountStore.getState().accounts;
  }

  if (accounts.length > 0) {
    // Null out client so the page doesn't fire data-loading effects
    // with a stale client reference while we're restoring accounts.
    set({ isLoading: true, client: null });

    // The offline hooks have to be there before the first request, or a
    // start without the server has nothing to paint from.
    if (!IS_LITE && useOfflineStore.getState().enabled.length > 0) {
      await import('@/lib/offline/offline-mode').then((offline) => offline.registerOfflineHooks()).catch(() => {});
    }

    // A wipe comes before anything from this device is shown: one a closed
    // window cut short, and what the instance has to say, briefly.
    if (!IS_LITE && (useOfflineStore.getState().enabled.length > 0 || getDesktopBridge()?.mode === 'instance' || wipeWorkWaiting())) {
      await import('@/lib/offline/device-wipe').then((wipe) => wipe.runDeviceGate()).catch(() => {});
      accounts = useAccountStore.getState().accounts;
      if (accounts.length === 0) {
        set({ isLoading: false, isAuthenticated: false, client: null, activeAccountId: null });
        return;
      }
    }

    await restoreRegisteredLogins(set, get, accounts);
    return;
  }

  endUnregisteredSession(set, get);
}

export function startUpActions(set: AuthSet, get: AuthGet): Pick<AuthState, 'checkAuth' | 'reconnectOfflineClients'> {
  let checkAuthInFlight: Promise<void> | null = null;

  return {
    checkAuth: () => {
      if (checkAuthInFlight) return checkAuthInFlight;
      const run = runCheckAuth(set, get).finally(() => {
        if (checkAuthInFlight === run) checkAuthInFlight = null;
      });
      checkAuthInFlight = run;
      return run;
    },

    reconnectOfflineClients: async () => {
      const offline = [...clients.entries()].filter(([, c]) => c.isOfflineOnly());
      if (offline.length === 0) return true;
      for (const [id] of offline) clients.delete(id);
      await withoutLocalCopy(() => get().checkAuth());
      const swapped = offline.every(([id]) => {
        const client = clients.get(id);
        return !!client && !client.isOfflineOnly();
      });
      // A login that came back without a client is gone from here on: its
      // rows and views go, as when it is removed.
      const { activeAccountId, client: activeClient } = get();
      for (const [id] of offline) {
        if (!clients.has(id) && id !== activeAccountId) forgetLoginRows(set, id, activeClient);
      }
      return swapped;
    },
  };
}
