import { JMAPClient } from '@/lib/jmap/client';
import { useAccountStore, type AccountEntry } from '@/stores/account-store';
import { debug } from '@/lib/debug';
import { isAppLockedNow } from '@/lib/app-lock/state';
import { IS_LITE } from '@/lib/lite';
import { trustClient } from '@/lib/offline/state';
import { requestWindowSession, type SharedAccountSession } from '@/lib/popout/channel';
import type { AuthState, AuthSet, AuthGet } from './types';
import { TransientAuthError, isTransientAuthError } from './login-errors';
import { syncStalwartAuthContext, keepsUntickedSignIn, readSlotCredential } from './slot-credentials';
import { holdClient } from './connected-clients';
import { bindClientStatusHandlers } from './client-events';
import { loadIdentities } from './identities';
import { mailServerKey } from '@/lib/offline/state';
import { isOtherAccountsSession } from './session-ownership';
import { clientForSlot, slotRestoreFailure, startOfflineClient } from './slot-restore';
import { initializeFeatureStores, signedInState } from './session-activation';

/** A pop-out window's start on another window's session. */

export function sharedSessionActions(set: AuthSet, get: AuthGet): Pick<AuthState, 'startSharedSession'> {
  return {
    startSharedSession: async (options) => {
      // Locked: not from another window, and not from the cookies either.
      if (isAppLockedNow()) return 'no-session';
      set({ isLoading: true, client: null });
      const accountStore = useAccountStore.getState();
      const answer = await requestWindowSession(options?.accountId ? { accountId: options.accountId } : {});
      const sessions = answer?.sessions ?? [];

      // No main window open: what the cookies still hold. A login made
      // without "Remember me" has nothing there, and that is no reason to
      // evict it: the list is the main window's business.
      const restoreFromCookies = async (entry: AccountEntry): Promise<JMAPClient | null> => {
        if (entry.awaitingSignIn) return null;
        if (entry.authMode !== 'oauth' && !entry.rememberMe && !IS_LITE && !(await keepsUntickedSignIn())) return null;
        const read = await readSlotCredential(entry);
        // Reading it may have found the account in another slot, or at another server.
        const account = accountStore.getAccountById(entry.id) ?? entry;
        if (!read.credential) {
          if (read.answer.status >= 500) throw new TransientAuthError(slotRestoreFailure(account), read.answer.status);
          return null;
        }
        // Connected by the caller, with no renewal timer of its own.
        if (!read.credential.session) {
          await syncStalwartAuthContext(account.serverUrl, account.username, `Bearer ${read.credential.accessToken}`, account.cookieSlot);
        }
        return clientForSlot(get, account, read.credential);
      };

      const adopt = async (accountId: string, shared?: SharedAccountSession): Promise<JMAPClient | null> => {
        const account = accountStore.getAccountById(accountId);
        if (!account) return null;
        // That window can still be signed in at another server on the host.
        const session = shared && mailServerKey(shared.serverUrl) === mailServerKey(account.serverUrl) ? shared : undefined;
        try {
          if (session?.offlineOnly) throw new TransientAuthError('The main window is offline', 503);
          const client = session
            ? JMAPClient.withSharedAuth(account.serverUrl, account.username, session.authHeader, session.authMode === 'oauth'
              ? () => get().refreshAccessToken({ accountId })
              : undefined)
            : await restoreFromCookies(account);
          if (!client) return null;
          bindClientStatusHandlers(client, set, get, accountId);
          await client.connect();
          if (!session && await isOtherAccountsSession(client, account)) {
            client.disconnect();
            return null;
          }
          trustClient(accountId, client);
          holdClient(accountId, client);
          accountStore.updateAccount(accountId, { isConnected: true, hasError: false });
          return client;
        } catch (error) {
          debug.error(`A pop-out could not use account ${accountId}:`, error);
          if (!isTransientAuthError(error)) return null;
          const offlineClient = await startOfflineClient(accountId, account.serverUrl, account.username);
          if (offlineClient) holdClient(accountId, offlineClient);
          return offlineClient;
        }
      };

      const targetId = options?.accountId
        ?? answer?.activeAccountId
        ?? accountStore.activeAccountId
        ?? accountStore.getDefaultAccount()?.id
        ?? null;
      const client = targetId ? await adopt(targetId, sessions.find((session) => session.accountId === targetId)) : null;
      const account = targetId ? accountStore.getAccountById(targetId) : undefined;
      if (!account || !client) {
        set({ isLoading: false, isAuthenticated: false, client: null });
        return 'no-session';
      }

      // The window's other logins: a draft may live in one (see
      // ComposerDraftData), and the Pro From picker lists them.
      const others = sessions.filter((session) => session.accountId !== account.id);
      if (others.length > 0) {
        void Promise.allSettled(others.map((session) => adopt(session.accountId, session))).then(() => {
          set((state) => ({ connectedAccountsRevision: state.connectedAccountsRevision + 1 }));
        });
      }

      accountStore.setActiveAccount(account.id);
      initializeFeatureStores(client);
      let loaded: ReturnType<typeof loadIdentities> = { identities: [], primaryIdentity: null };
      try {
        loaded = loadIdentities(await client.getIdentities(), account.username, account.id);
      } catch (error) {
        debug.error('Failed to load identities in a pop-out:', error);
      }
      set({ ...signedInState(account, client), identities: loaded.identities, primaryIdentity: loaded.primaryIdentity });
      return 'ready';
    },
  };
}
