import { JMAPClient } from '@/lib/jmap/client';
import { useAccountStore, type AccountEntry } from '@/stores/account-store';
import { IS_LITE } from '@/lib/lite';
import { checkStoreOwner, useOfflineStore } from '@/lib/offline/state';
import type { AuthSet, AuthGet } from './types';
import { syncStalwartAuthContext, clientForSession, type SlotCredential } from './slot-credentials';
import { holdClient } from './connected-clients';
import { bindClientStatusHandlers } from './client-events';
import { scheduleRefresh } from './refresh-schedule';
import { isOtherAccountsSession } from './session-ownership';

/** Bringing a login back from its slot's cookies, or from the device when the server is out of reach. */

/** A client for a slot's credential. An OAuth one renews its token through its own account. */
export function clientForSlot(get: AuthGet, account: AccountEntry, credential: SlotCredential): JMAPClient {
  return credential.session
    ? clientForSession(credential.session)
    : JMAPClient.withBearer(account.serverUrl, credential.accessToken, account.username, () => get().refreshAccessToken({ accountId: account.id }), credential.expiresIn);
}

/**
 * Connect a slot's client and keep it. The Stalwart context is written while
 * it connects, and an OAuth login's renewal is scheduled. The client is
 * returned only once it connected, and only when the session is the account's:
 * a slot that holds another account's sign-in would open that one's mail
 * under this one's name.
 */
export async function connectSlotClient(
  set: AuthSet,
  get: AuthGet,
  entry: AccountEntry,
  credential: SlotCredential,
  /** Another window signed in anew, and this one takes it from the slot. */
  { newSignIn = false } = {},
): Promise<JMAPClient> {
  // Reading the credential may have found the account in another slot.
  const account = useAccountStore.getState().getAccountById(entry.id) ?? entry;
  const client = clientForSlot(get, account, credential);
  bindClientStatusHandlers(client, set, get, account.id);
  const contextSync = syncStalwartAuthContext(
    credential.session?.serverUrl ?? account.serverUrl,
    credential.session?.username ?? account.username,
    client.getAuthHeader(),
    account.cookieSlot,
  );
  await client.connect();
  if (await isOtherAccountsSession(client, account)) {
    client.disconnect();
    throw new Error(`Slot ${account.cookieSlot} holds another account's sign-in`);
  }
  // Before the client is used for anything. Stopped here, the account waits for a sign-in, which says why.
  await checkStoreOwner(account.id, client, client.getServerUrl(), { kept: !newSignIn }).catch((error) => {
    client.disconnect();
    throw error;
  });
  holdClient(account.id, client);
  if (credential.expiresIn !== undefined) {
    scheduleRefresh(credential.expiresIn, () => get().refreshAccessToken({ accountId: account.id }), account.id);
  }
  await contextSync;
  return client;
}

/** The debug label of a slot restore the server didn't answer. */
export function slotRestoreFailure(account: AccountEntry): string {
  return account.authMode === 'oauth' ? 'Token refresh failed' : 'Session restore failed';
}

/**
 * A client for an account that couldn't be restored because the server
 * can't be reached, from the session kept with its offline data (#523);
 * null without offline mode for that account. Loaded on demand: offline
 * mode imports this store.
 */
export async function startOfflineClient(accountId: string, serverUrl: string, username: string): Promise<JMAPClient | null> {
  if (IS_LITE) return null;
  try {
    const offline = await import('@/lib/offline/offline-mode');
    // Only without a network or a server: a server that refused one request
    // (an overload without CORS headers, a 5xx) gets the usual error.
    if (!(await offline.serverUnreachable(serverUrl))) return null;
    const session = await offline.offlineSessionFor(accountId);
    if (!session) return null;
    offline.markStartedOffline();
    return JMAPClient.fromOfflineSession(serverUrl, username, session);
  } catch {
    return null;
  }
}

/**
 * The account's local copy, to show right away while the real connect runs. A
 * client that answers from the device only; null without the local store for
 * that account, and the start goes the usual way.
 */
export async function startLocalCopyClient(accountId: string, serverUrl: string, username: string): Promise<JMAPClient | null> {
  if (IS_LITE || skipLocalCopy || !useOfflineStore.getState().enabled.includes(accountId)) return null;
  try {
    const offline = await import('@/lib/offline/offline-mode');
    // A store that has no folders yet has nothing to show: the snapshot stays up.
    const session = await offline.offlineSessionFor(accountId, { withFolders: true });
    return session ? JMAPClient.fromOfflineSession(serverUrl, username, session) : null;
  } catch {
    return null;
  }
}

// While device-only clients get replaced, restoring goes straight to the server.
let skipLocalCopy = false;

export async function withoutLocalCopy(run: () => Promise<void>): Promise<void> {
  skipLocalCopy = true;
  try {
    await run();
  } finally {
    skipLocalCopy = false;
  }
}
