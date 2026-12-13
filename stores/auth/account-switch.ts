import { useSettingsStore } from '@/stores/settings-store';
import { useAccountStore } from '@/stores/account-store';
import { debug } from '@/lib/debug';
import { replaceWindowLocation } from '@/lib/browser-navigation';
import { snapshotAccount, restoreAccount, clearAllStores } from '@/lib/account-state-manager';
import { accountRefusedByDesktopPolicy } from '@/lib/desktop/refused-accounts';
import type { ForcedSignOutKind } from '@/lib/offline/credentials-rejected';
import type { AuthState, AuthSet, AuthGet } from './types';
import { isRateLimitError, TransientAuthError, isTransientAuthError, forcedSignOutOf } from './login-errors';
import { keepsUntickedSignIn, clearSlotCredentials, readSlotCredential } from './slot-credentials';
import { refusedAtConnect, clients } from './connected-clients';
import { ACCOUNT_REFUSED, noteRefusedLogin } from './client-events';
import { requireAccountSignIn } from './account-eviction';
import { syncAccountDisplayName, loadIdentities, resumeSettingsSync, identityFields } from './identities';
import { getLocaleLoginPath } from './login-redirect';
import { connectedAccountCandidates, classifySessionMatch } from './session-ownership';
import { connectSlotClient, slotRestoreFailure } from './slot-restore';
import { initializeFeatureStores, signedInState } from './session-activation';

/** Switching the active account. */

/**
 * Account switches can overlap (click B, then C before B lands). Each switch
 * takes a generation and gives up at its next await once a newer one has
 * started, so only the last click is applied.
 */
let switchGeneration = 0;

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

export function accountSwitchActions(set: AuthSet, get: AuthGet): Pick<AuthState, 'switchAccount'> {
  return {
    switchAccount: async (accountId: string) => {
      const state = get();
      if (state.activeAccountId === accountId) return;
      const generation = ++switchGeneration;
      const superseded = () => generation !== switchGeneration;

      const accountStore = useAccountStore.getState();
      const targetAccount = accountStore.getAccountById(accountId);
      if (!targetAccount || accountRefusedByDesktopPolicy(targetAccount)) return;
      /** Back to the account the switch started from, while it is still connected. */
      const backToPrevious = (error: string | null): boolean => {
        const previousId = state.activeAccountId;
        if (!previousId || previousId === accountId) return false;
        const prevClient = clients.get(previousId);
        const prevAccount = accountStore.getAccountById(previousId);
        if (!prevClient || !prevAccount) return false;
        restoreAccount(previousId);
        storesClearedForSwitch = false;
        accountStore.setActiveAccount(previousId);
        set({ ...signedInState(prevAccount, prevClient), error });
        return true;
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
      let targetRestoreRateLimited = false;
      // An outage (5xx, 429, no network) says nothing against the sign-in.
      let targetRestoreTransient = false;
      let targetForced: ForcedSignOutKind | null = null;

      if (!targetClient) {
        // Null out the client immediately so the page doesn't fire data-loading
        // effects with the old client while stores are being cleared.
        set({ isLoading: true, client: null, isRateLimited: false, rateLimitUntil: null });

        // Snapshot current account, then clear - there's nothing to keep on
        // screen during the network round-trip.
        snapshotAndClearForSwitch(get().activeAccountId);
        await useSettingsStore.getState().flushSync();
        useSettingsStore.getState().disableSync();

        // Client not connected - try to restore
        try {
          if (targetAccount.authMode === 'oauth' || targetAccount.rememberMe || await keepsUntickedSignIn()) {
            const read = await readSlotCredential(targetAccount);
            if (read.credential) {
              targetClient = await connectSlotClient(set, get, targetAccount, read.credential);
            } else {
              if (read.answer.status === 401) targetForced = await forcedSignOutOf(read.answer);
              if (read.answer.status >= 500 || read.answer.status === 429) {
                throw new TransientAuthError(slotRestoreFailure(targetAccount), read.answer.status);
              }
            }
          }
        } catch (err) {
          debug.error(`Failed to restore client for ${accountId}:`, err);
          if (isRateLimitError(err)) {
            targetRestoreRateLimited = true;
          } else if (isTransientAuthError(err)) {
            targetRestoreTransient = true;
          }
        }
      }

      // A newer switch owns the screen now. A client restored here stays in
      // the pool for when the account is picked again.
      if (superseded()) return;

      if (!targetClient) {
        if (targetRestoreRateLimited || targetRestoreTransient) {
          if (backToPrevious('connection_failed')) return;
          set({ isLoading: false, error: 'connection_failed', isRateLimited: false, rateLimitUntil: null });
          return;
        }

        // Cannot restore - remove the stale account and redirect to login
        if (targetForced) noteRefusedLogin(accountId, true, targetForced);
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

      // GUARD: verify the connected session actually belongs to the target
      // account before we bind it. A corrupted slot->token mapping (e.g.
      // persisted client state left over from an older build, or any future
      // slot desync) can hand back a *different* account's token; the
      // connection then succeeds and we would silently show the wrong
      // mailbox. We accept the session when it matches the stored accountId
      // OR the server identity captured at this account's login (so a short
      // login username the server canonicalizes to a full address is still
      // recognized). On a genuine mismatch, drop the poisoned cookies for
      // this slot and force a clean re-auth instead of surfacing someone
      // else's mail.
      const connectedCandidates = await connectedAccountCandidates(targetClient, targetAccount.serverUrl);
      if (superseded()) return;
      // The server refused the login as a whole, now or before (#1539): it would
      // refuse every load the switch starts. Ask for a sign-in instead, the way
      // an account restored from the backup does.
      if (targetClient.isAccessRefused?.()) {
        accountStore.updateAccount(accountId, { isConnected: false, hasError: true, errorMessage: ACCOUNT_REFUSED });
        replaceWindowLocation(`${getLocaleLoginPath()}?mode=add-account&username=${encodeURIComponent(targetAccount.username)}`);
        return;
      }
      const verdict = classifySessionMatch(connectedCandidates, accountId, targetAccount.serverIdentifiers);
      if (verdict === 'reject') {
        debug.error(`switchAccount: slot ${targetAccount.cookieSlot} for ${accountId} resolved to [${connectedCandidates.join(", ")}] — forcing re-auth`);
        clients.delete(accountId);
        try { targetClient.disconnect(); } catch { /* noop */ }
        void clearSlotCredentials(targetAccount.cookieSlot, true);
        accountStore.updateAccount(accountId, { isConnected: false, hasError: true, errorMessage: 'session_mismatch' });
        set({ isLoading: false, error: 'connection_failed', activeAccountId: state.activeAccountId });
        replaceWindowLocation(getLocaleLoginPath());
        return;
      }
      // Refresh (or, for a legacy 'trust' entry, establish) the identity
      // baseline now that we've confirmed a good session.
      if (connectedCandidates.length > 0) {
        accountStore.updateAccount(accountId, { serverIdentifiers: connectedCandidates });
      }

      // Seamless path: the outgoing account is still on screen (we deferred
      // clearing it), so snapshot + clear it now - synchronously, right before
      // the restore and client swap below - so the UI never blanks between the
      // two accounts. The network path already snapshotted and cleared above.
      // The settings flush is a request, so it goes first: awaited after the
      // clear, the list showed "No emails" until it came back.
      if (wasConnected) {
        await useSettingsStore.getState().flushSync();
        useSettingsStore.getState().disableSync();
        if (superseded()) return;
        snapshotAndClearForSwitch(get().activeAccountId);
      }

      // Restore cached state or fetch fresh
      const restored = restoreAccount(accountId);
      storesClearedForSwitch = false;
      accountStore.setActiveAccount(accountId);
      accountStore.updateAccount(accountId, { isConnected: true, hasError: false, errorMessage: undefined });

      // The identities in the same update, so the name changes at once.
      // Without a snapshot the stores were cleared, and they load below.
      set({ ...signedInState(targetAccount, targetClient), ...identityFields() });

      if (!restored) {
        // Fetch fresh data
        try {
          const { identities, primaryIdentity } = loadIdentities(await targetClient.getIdentities(), targetAccount.username);
          // Switched on again while these loaded: they belong to this
          // account, not the one now active.
          if (superseded()) return;
          set({ identities, primaryIdentity });
          initializeFeatureStores(targetClient);
        } catch (err) {
          debug.error(`Failed to load data for ${accountId}:`, err);
        }
      }
      void syncAccountDisplayName(accountId, targetClient, get().primaryIdentity?.name);

      // Sync settings
      resumeSettingsSync(set, targetAccount);
    },
  };
}
