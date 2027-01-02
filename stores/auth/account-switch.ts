import type { JMAPClient } from '@/lib/jmap/client';
import { useSettingsStore } from '@/stores/settings-store';
import { useAccountStore, type AccountEntry } from '@/stores/account-store';
import { debug } from '@/lib/debug';
import { checkStoreOwner } from '@/lib/offline/state';
import { RateLimitError } from '@/lib/jmap/core/errors';
import { replaceWindowLocation } from '@/lib/browser-navigation';
import { snapshotAccount, restoreAccount, clearAllStores } from '@/lib/account-state-manager';
import { accountRefusedByDesktopPolicy } from '@/lib/desktop/refused-accounts';
import type { ForcedSignOutKind } from '@/lib/offline/credentials-rejected';
import type { AuthState, AuthSet, AuthGet } from './types';
import { TransientAuthError, classifyLoginError, endsSession, isTransientAuthError, forcedSignOutOf } from './login-errors';
import { keepsUntickedSignIn, clearSlotCredentials, readSlotCredential } from './slot-credentials';
import { refusedAtConnect, clients } from './connected-clients';
import { ACCOUNT_REFUSED, noteRefusedLogin } from './client-events';
import { requireAccountSignIn } from './account-eviction';
import { syncAccountDisplayName, loadIdentities, resumeSettingsSync, identityFields } from './identities';
import { getLocaleLoginPath } from './login-redirect';
import { connectedAccountCandidates, classifySessionMatch, hasOtherOwner, isRenamedAccount, ownName, sessionMarks } from './session-ownership';
import { connectSlotClient, slotRestoreFailure } from './slot-restore';
import { initializeFeatureStores, signedInState } from './session-activation';

/** Switching the active account. */

/**
 * Account switches can overlap (click B, then C before B lands). Each switch
 * takes a generation and gives up at its next await once a newer one has
 * started, so only the last click is applied.
 */
let switchGeneration = 0;

/** The account a running switch goes to, until that switch is done. */
let switchTarget: string | null = null;

/**
 * True while a switch has cleared the stores and not yet filled them with
 * the target account. A switch starting then must not snapshot the empty
 * stores over the outgoing account's cached state.
 */
let storesClearedForSwitch = false;

/**
 * Snapshot the account whose data is on screen right now and clear the
 * stores. Reads the active account when it runs, not when the switch began:
 * an overlapping switch may have changed it in between, and a snapshot under
 * the wrong key would later restore one account's identities (and so its
 * From address) into another.
 */
function snapshotAndClearForSwitch(activeAccountId: string | null): void {
  if (!storesClearedForSwitch && activeAccountId) {
    snapshotAccount(activeAccountId);
  }
  clearAllStores();
  storesClearedForSwitch = true;
}

/** Show `accountId` again from its snapshot, while it is still connected. */
function showConnectedAccount(set: AuthSet, accountId: string, error: string | null): boolean {
  const accountStore = useAccountStore.getState();
  const client = clients.get(accountId);
  const account = accountStore.getAccountById(accountId);
  if (!client || !account) return false;
  restoreAccount(accountId, client);
  storesClearedForSwitch = false;
  accountStore.setActiveAccount(accountId);
  set({ ...signedInState(account, client), error });
  // Only a switch that had to restore its target went far enough to clear the
  // screen, and that one switched the settings sync off before it went out.
  void resumeSettingsSync(set, account);
  return true;
}

/**
 * The active account was picked again while a switch away from it runs: it is
 * the last one picked, so that switch gives up at its next await.
 */
function stayOnActiveAccount(set: AuthSet, accountId: string): void {
  if (storesClearedForSwitch && !showConnectedAccount(set, accountId, null)) return;
  switchGeneration += 1;
  switchTarget = null;
}

interface SwitchRestore {
  /** Connected, or none. */
  client: JMAPClient | undefined;
  /** An outage (5xx, 429, no network): it says nothing against the sign-in. */
  outage: boolean;
  /** What a refusal said about the login. */
  forced: ForcedSignOutKind | null;
}

/** Bring back the client of an account switched to that has none connected. */
async function restoreSwitchTarget(set: AuthSet, get: AuthGet, targetAccount: AccountEntry): Promise<SwitchRestore> {
  const result: SwitchRestore = { client: undefined, outage: false, forced: null };
  try {
    if (targetAccount.authMode === 'oauth' || targetAccount.rememberMe || await keepsUntickedSignIn()) {
      const read = await readSlotCredential(targetAccount);
      if (read.credential) {
        result.client = await connectSlotClient(set, get, targetAccount, read.credential);
      } else {
        if (!(await endsSession(read.answer))) throw new TransientAuthError(slotRestoreFailure(targetAccount), read.answer.status);
        if (read.answer.status === 401) result.forced = await forcedSignOutOf(read.answer);
      }
    }
  } catch (err) {
    debug.error(`Failed to restore client for ${targetAccount.id}:`, err);
    result.outage = err instanceof RateLimitError || isTransientAuthError(err);
  }
  return result;
}

/**
 * GUARD: verify the connected session actually belongs to the target
 * account before we bind it. A corrupted slot->token mapping (e.g.
 * persisted client state left over from an older build, or any future
 * slot desync) can hand back a *different* account's token; the
 * connection then succeeds and we would silently show the wrong
 * mailbox. We accept the session when it matches the stored accountId
 * OR the server identity captured at this account's login (so a short
 * login username the server canonicalizes to a full address is still
 * recognized), or when it is the account's mailbox under a new name
 * (isRenamedAccount). Another owner of the mailbox settles it before any
 * name does. On a genuine mismatch, drop the poisoned cookies for
 * this slot and force a clean re-auth instead of surfacing someone
 * else's mail. False when the switch stops here.
 */
function acceptSwitchTarget(
  set: AuthSet,
  previousAccountId: string | null,
  targetAccount: AccountEntry,
  targetClient: JMAPClient,
  connectedCandidates: string[],
): boolean {
  const accountStore = useAccountStore.getState();
  const accountId = targetAccount.id;
  // The server refused the login as a whole, now or before (#1539): it would
  // refuse every load the switch starts. Ask for a sign-in instead, the way
  // an account restored from the backup does.
  if (targetClient.isAccessRefused?.()) {
    accountStore.updateAccount(accountId, { isConnected: false, hasError: true, errorMessage: ACCOUNT_REFUSED });
    replaceWindowLocation(`${getLocaleLoginPath()}?mode=add-account&username=${encodeURIComponent(targetAccount.username)}`);
    return false;
  }
  const verdict = classifySessionMatch(connectedCandidates, ownName(targetAccount), targetAccount.serverIdentifiers);
  if (hasOtherOwner(targetClient, targetAccount) || (verdict === 'reject' && !isRenamedAccount(targetClient, targetAccount, connectedCandidates))) {
    debug.error(`switchAccount: slot ${targetAccount.cookieSlot} for ${accountId} resolved to [${connectedCandidates.join(", ")}] — forcing re-auth`);
    clients.delete(accountId);
    try { targetClient.disconnect(); } catch { /* noop */ }
    void clearSlotCredentials(accountStore.getAccountById(accountId)?.cookieSlot ?? targetAccount.cookieSlot);
    accountStore.updateAccount(accountId, { isConnected: false, hasError: true, errorMessage: 'session_mismatch' });
    set({ isLoading: false, error: 'connection_failed', activeAccountId: previousAccountId });
    replaceWindowLocation(getLocaleLoginPath());
    return false;
  }
  // Refresh (or, for a legacy 'trust' entry, establish) the identity
  // baseline now that we've confirmed a good session.
  if (connectedCandidates.length > 0) {
    accountStore.updateAccount(accountId, { serverIdentifiers: connectedCandidates, ...sessionMarks(targetClient) });
  }
  return true;
}

export function accountSwitchActions(set: AuthSet, get: AuthGet): Pick<AuthState, 'switchAccount'> {
  return {
    switchAccount: async (accountId: string) => {
      if (get().activeAccountId === accountId) {
        if (switchTarget && switchTarget !== accountId) stayOnActiveAccount(set, accountId);
        return;
      }
      const generation = ++switchGeneration;
      switchTarget = accountId;
      try {
        await switchTo(set, get, accountId, generation);
      } finally {
        if (generation === switchGeneration) switchTarget = null;
      }
    },
  };
}

async function switchTo(set: AuthSet, get: AuthGet, accountId: string, generation: number): Promise<void> {
  const state = get();
  const superseded = () => generation !== switchGeneration;

  const accountStore = useAccountStore.getState();
  const targetAccount = accountStore.getAccountById(accountId);
  if (!targetAccount || accountRefusedByDesktopPolicy(targetAccount)) return;
  /** Back to the account the switch started from, while it is still connected. */
  const backToPrevious = (error: string | null): boolean => {
    const previousId = state.activeAccountId;
    if (!previousId || previousId === accountId) return false;
    return showConnectedAccount(set, previousId, error);
  };
  // Restored from the account list backup and never signed in here:
  // there is no session to resume, so ask for the password instead.
  if (targetAccount.awaitingSignIn && !clients.has(accountId)) {
    replaceWindowLocation(`${getLocaleLoginPath()}?mode=add-account&account=${encodeURIComponent(accountId)}`);
    return;
  }

  // A switch between two already-connected accounts is done seamlessly:
  // the current account's client and mail stay on screen while we verify
  // the target session, then the store state is swapped in one synchronous
  // batch (further below). Nulling the client / raising isLoading here
  // would trip the page's full-screen loading gate and blank the whole app
  // mid-switch, so we only do that when the target must be re-connected
  // over the network (nothing worth keeping on screen while we wait).
  let targetClient = clients.get(accountId);
  const wasConnected = !!targetClient;
  let restore: SwitchRestore = { client: undefined, outage: false, forced: null };

  if (!targetClient) {
    // Null out the client immediately so the page doesn't fire data-loading
    // effects with the old client while stores are being cleared.
    set({ isLoading: true, client: null, isRateLimited: false, rateLimitUntil: null });

    // Snapshot current account, then clear - there's nothing to keep on
    // screen during the network round-trip.
    snapshotAndClearForSwitch(get().activeAccountId);
    await useSettingsStore.getState().flushSync();
    if (superseded()) return;
    useSettingsStore.getState().disableSync();

    restore = await restoreSwitchTarget(set, get, targetAccount);
    targetClient = restore.client;
  }

  // A newer switch owns the screen now. A client restored here stays in
  // the pool for when the account is picked again.
  if (superseded()) return;

  if (!targetClient) {
    if (restore.outage) {
      if (backToPrevious('connection_failed')) return;
      set({ isLoading: false, error: 'connection_failed', isRateLimited: false, rateLimitUntil: null });
      return;
    }

    // Cannot restore - remove the stale account and redirect to login
    if (restore.forced) noteRefusedLogin(accountId, true, restore.forced);
    else if (refusedAtConnect.has(accountId)) noteRefusedLogin(accountId, false);
    refusedAtConnect.delete(accountId);
    await requireAccountSignIn(accountId, get().client);
    if (superseded()) return;

    if (backToPrevious(get().error)) return;

    set({ isLoading: false });
    // Redirect to login so the user can re-authenticate
    replaceWindowLocation(getLocaleLoginPath());
    return;
  }

  // A client connected just now has answered already; one that sat
  // connected in the background is asked again, which is also how a login
  // deleted on the server since shows up here (acceptSwitchTarget).
  const connectedCandidates = await connectedAccountCandidates(targetClient, targetAccount.serverUrl, { fresh: wasConnected });
  if (superseded()) return;
  if (!acceptSwitchTarget(set, state.activeAccountId, targetAccount, targetClient, connectedCandidates)) return;
  // Its session is right. Whether what is kept here is its too comes before anything of it shows.
  if (!targetClient.isOfflineOnly?.()) {
    try {
      await checkStoreOwner(accountId, targetClient, targetClient.getServerUrl(), { kept: true });
    } catch (error) {
      debug.error(`switchAccount: what is kept for ${accountId} is in the way:`, error);
      await requireAccountSignIn(accountId, get().client);
      if (superseded() || backToPrevious(classifyLoginError(error))) return;
      set({ isLoading: false });
      replaceWindowLocation(getLocaleLoginPath());
      return;
    }
    if (superseded()) return;
  }

  // Seamless path: the outgoing account is still on screen (we deferred
  // clearing it), so snapshot + clear it now - synchronously, right before
  // the restore and client swap below - so the UI never blanks between the
  // two accounts. The network path already snapshotted and cleared above.
  // The settings flush is a request, so it goes first: awaited after the
  // clear, the list showed "No emails" until it came back.
  if (wasConnected) {
    await useSettingsStore.getState().flushSync();
    if (superseded()) return;
    useSettingsStore.getState().disableSync();
    snapshotAndClearForSwitch(get().activeAccountId);
  }

  // Restore cached state or fetch fresh
  const restored = restoreAccount(accountId, targetClient);
  storesClearedForSwitch = false;
  accountStore.setActiveAccount(accountId);
  accountStore.updateAccount(accountId, { isConnected: true, hasError: false, errorMessage: undefined });

  // The identities in the same update, so the name changes at once.
  // Without a snapshot the stores were cleared, and they load below.
  set({ ...signedInState(accountStore.getAccountById(accountId) ?? targetAccount, targetClient), ...identityFields() });

  if (!restored) {
    // Fetch fresh data
    try {
      const rawIdentities = await targetClient.getIdentities();
      // Switched on again while these loaded: they belong to this
      // account, not the one now active.
      if (superseded()) return;
      const { identities, primaryIdentity } = loadIdentities(rawIdentities, targetAccount.username, targetAccount.id);
      set({ identities, primaryIdentity });
      initializeFeatureStores(targetClient);
    } catch (err) {
      debug.error(`Failed to load data for ${accountId}:`, err);
    }
  }
  // A snapshot taken before the addresses had loaded holds none.
  const identitiesLoaded = restored && get().identities.length === 0 ? get().refreshIdentities() : undefined;
  void syncAccountDisplayName(accountId, targetClient, get().primaryIdentity?.name);

  // Sync settings
  void resumeSettingsSync(set, targetAccount, identitiesLoaded);
}
