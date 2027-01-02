import { useAccountStore, type AccountEntry } from '@/stores/account-store';
import { debug } from '@/lib/debug';
import { readText, writeText } from '@/lib/browser-storage';
import { replaceWindowLocation } from '@/lib/browser-navigation';
import { isStoreInTheWay } from '@/lib/offline/state';
import { flushComposers } from '@/lib/compose-flush-registry';
import { notifyParent } from '@/lib/iframe-bridge';
import { authHooks } from '@/lib/plugin-hooks';
import { LOGIN_REFUSED_EVENT, type LoginRefusedDetail } from '@/lib/auth/login-news';
import { requestWindowSession } from '@/lib/popout/channel';
import { isPopoutWindow } from '@/lib/popout/window-role';
import type { AuthState, AuthSet, AuthGet } from './types';
import { forcedSignOutOf } from './login-errors';
import { closingSlots, syncStalwartAuthContext, fetchSlotAccessToken, sessionInsteadOfTokens, goOnWithSession, readSlotCredential, SLOT_OF_OTHER_ACCOUNT } from './slot-credentials';
import { clients } from './connected-clients';
import { EXPIRY_DRAFT_FLUSH_MS, noteRefusedLogin, saveDraftsBeforeExpiry } from './client-events';
import { forgetLoginRows, requireAccountSignIn } from './account-eviction';
import { markSessionExpired } from './login-redirect';
import { refreshInFlight, trackRefresh, refreshDone, nextRefreshRetrySeconds, resetRefreshBackoff, MAX_PERMANENT_REFRESH_FAILURES, recordPermanentRefreshFailure, scheduleRefresh, clearRefreshTimer } from './refresh-schedule';
import { mailServerKey } from '@/lib/offline/state';
import { adoptSignInOf, signedInAtOtherServer, signInElsewhere, signInGenerations } from './session-ownership';
import { connectSlotClient } from './slot-restore';

/** Renewing an account's access token. */

/** Told when a pop-out's session can't be renewed any more and no main window is left to do it. */
export const SHARED_SESSION_ENDED_EVENT = 'bulwark:shared-session-ended';

function bearerToken(header: string): string | null {
  return header.startsWith('Bearer ') ? header.slice('Bearer '.length) : null;
}

/**
 * A new token for a pop-out, whose credential the server just refused. It asks
 * the main window first: that one owns the renewal, and usually already has
 * the next token. Only with no main window left does the pop-out renew, under
 * the same lock (fetchSlotAccessToken), and it never signs anyone out.
 */
async function renewSharedToken(accountId: string): Promise<string | null> {
  const client = clients.get(accountId);
  const account = useAccountStore.getState().getAccountById(accountId);
  if (!client || !account) return null;
  const rejected = client.getAuthHeader();
  try {
    const answer = await requestWindowSession({ accountId, rejectedAuthHeader: rejected });
    const shared = answer?.sessions.find((session) => session.accountId === accountId && mailServerKey(session.serverUrl) === mailServerKey(client.getServerUrl()));
    if (shared) return shared.authHeader === rejected ? null : bearerToken(shared.authHeader);

    if (signedInAtOtherServer(accountId, client.getServerUrl())) {
      window.dispatchEvent(new Event(SHARED_SESSION_ENDED_EVENT));
      return null;
    }
    let res = await fetchSlotAccessToken(account.cookieSlot, { remember: account.rememberMe, account });
    if (res.ok) {
      let { access_token } = await res.json();
      // The cached token is the one the server refused.
      if (`Bearer ${access_token}` === rejected) {
        res = await fetchSlotAccessToken(account.cookieSlot, { force: true, remember: account.rememberMe, account });
        if (res.ok) ({ access_token } = await res.json());
      }
      if (res.ok) {
        await syncStalwartAuthContext(account.serverUrl, account.username, `Bearer ${access_token}`, account.cookieSlot);
        return access_token;
      }
    }
    if ((res.status === 401 || res.status === 409) && typeof window !== 'undefined') window.dispatchEvent(new Event(SHARED_SESSION_ENDED_EVENT));
    return null;
  } catch (error) {
    debug.error('Token renewal in a pop-out failed:', error);
    return null;
  }
}

/** The accounts whose outdated sign-in was dealt with, by id and sign-in: every refused request asks again. */
const outdated = new Set<string>();

/**
 * In this tab's sessionStorage: the sign-ins whose refused slot the page started again for, by
 * slot and time, as an address would outlive the sign-out. Where that is refused, it does so each time.
 */
const startedAgainKey = (account: AccountEntry) => `bulwark:started-again:${account.cookieSlot}|${account.signedInAt ?? ''}`;
/** Those this page said so about. Not in `outdated`: a sign-out that follows still leaves. */
const saidRefusedAgain = new Set<string>();

function sayPageRefused(account: AccountEntry): void {
  const detail: LoginRefusedDetail = { account: account.email || account.username, ended: true, draftsUnsaved: false };
  window.dispatchEvent(new CustomEvent(LOGIN_REFUSED_EVENT, { detail }));
}

/**
 * The page runs on a sign-in of the account that another tab replaced. When
 * it is the one on screen, its open messages are saved and the page starts
 * again from the stored list. It stays open, and says so, when that would
 * lose a message or the sign-in of an account that doesn't outlive a reload,
 * and when the server refuses its slot (`slotRefused`) again after a start for that.
 */
export async function startPageAgain(get: AuthGet, account: AccountEntry, { slotRefused = false } = {}): Promise<void> {
  clearRefreshTimer(account.id);
  const key = `${account.id}|${account.signedInAt ?? ''}`;
  if (outdated.has(key)) {
    // Held open by a message or another account, and by now without a password the server takes.
    if (clients.get(account.id)?.isPasswordRefused?.()) sayPageRefused(account);
    return;
  }
  if (slotRefused && readText(startedAgainKey(account), 'session') !== null) {
    if (!saidRefusedAgain.has(key)) notifySignInAgain();
    saidRefusedAgain.add(key);
    return;
  }
  outdated.add(key);
  const reloadLoses = useAccountStore.getState().accounts.some((other) => other.id !== account.id && !other.rememberMe && clients.has(other.id));
  if (get().activeAccountId !== account.id || reloadLoses) return notifySignInAgain();
  // A save that needs a new token gets none at once instead of waiting on this renewal.
  closingSlots.add(account.cookieSlot);
  const saved = await flushComposers(EXPIRY_DRAFT_FLUSH_MS).catch(() => null);
  if (!saved || saved.failed > 0 || saved.timedOut) {
    closingSlots.delete(account.cookieSlot);
    return notifySignInAgain();
  }
  // Nothing of it writes this page's list any more.
  clients.get(account.id)?.disconnect();
  if (slotRefused) writeText(startedAgainKey(account), '1', 'session');
  replaceWindowLocation(window.location.pathname + window.location.search);
}

/**
 * Another tab signed the account in again, with a password or a pasted token:
 * its client here has no token to renew any more. On screen, the page starts
 * again. In the background, a new client takes over from it; when that fails,
 * the account has none, and the next switch to it tries again.
 */
export async function takeUpNewSignIn(set: AuthSet, get: AuthGet, { id }: AccountEntry): Promise<void> {
  const { getAccountById, updateAccount } = useAccountStore.getState();
  const account = getAccountById(id);
  if (!account) return;
  if (get().activeAccountId === id) return startPageAgain(get, account);
  clearRefreshTimer(id);
  clients.get(id)?.disconnect();
  clients.delete(id);
  updateAccount(id, { isConnected: false });
  let refused = false;
  try {
    const read = await readSlotCredential(account);
    const current = getAccountById(id);
    // Signed out, or connected by a switch to it meanwhile.
    if (!current || current.awaitingSignIn || clients.has(id)) return;
    if (read.credential) {
      await connectSlotClient(set, get, current, read.credential, { newSignIn: true });
      updateAccount(id, { isConnected: true, hasError: false, errorMessage: undefined });
      set((state) => ({ connectedAccountsRevision: state.connectedAccountsRevision + 1 }));
      return;
    }
    refused = read.answer.status < 500 && read.answer.status !== 429;
  } catch (error) {
    debug.error(`Could not connect ${id} with its new sign-in:`, error);
    // The slot has a sign-in that didn't get through: a start would take it for one that had.
    if (isStoreInTheWay(error)) {
      await requireAccountSignIn(id, get().client);
      return notifySignInAgain();
    }
  }
  if (clients.has(id)) return;
  if (get().activeAccountId !== id) forgetLoginRows(set, id, get().client);
  if (refused) notifySignInAgain();
}

/**
 * The page still shows an account whose slot went to another one. While the
 * page starts there is no client yet, and the restore decides.
 */
async function leaveLostSlot(get: AuthGet, account: AccountEntry): Promise<void> {
  if (clients.has(account.id)) await startPageAgain(get, account);
  else clearRefreshTimer(account.id);
}

export function notifySignInAgain(): void {
  void import('@/stores/toast-store').then(({ toast }) => {
    toast.error('Your session could not be renewed', 'Sign in again to continue.');
  }).catch(() => {});
}

// Only re-arm a failed refresh while someone is still signed in to that
// account. A sign-out during the outage - or while the request was in
// flight - must end the retry loop instead of keeping it alive with
// doomed requests (#588).
function shouldRetryRefresh(get: AuthGet, slot: number, accountId?: string): boolean {
  if (closingSlots.has(slot)) return false;
  if (accountId) return !!useAccountStore.getState().getAccountById(accountId);
  return get().isAuthenticated;
}

/** The server refused to renew the login's session: it signs out, the data waits. */
async function endRefusedSession(get: AuthGet, res: Response, accountId: string | null, slot: number): Promise<void> {
  resetRefreshBackoff(accountId ?? undefined);
  const forced = await forcedSignOutOf(res);
  // Only this login's refresh token was refused.
  if (accountId && accountId !== get().activeAccountId) {
    if (forced) noteRefusedLogin(accountId, true, forced);
    // The worker may be waiting for this auth answer before it can close.
    void requireAccountSignIn(accountId, get().client).catch((error) => debug.error('Account cleanup failed:', error));
    return;
  }
  const draftsUnsaved = await saveDraftsBeforeExpiry(slot);
  if (forced && accountId) noteRefusedLogin(accountId, true, forced);
  // Another account may have become active while the drafts saved.
  if (accountId && accountId !== get().activeAccountId) {
    void requireAccountSignIn(accountId, get().client).catch((error) => debug.error('Account cleanup failed:', error));
    return;
  }
  notifyParent('sso:session-expired');
  markSessionExpired();
  get().logout({
    endProviderSession: false,
    keepLocalData: true,
    ...(forced === 'session' ? { reason: 'max', ...(draftsUnsaved ? { draftsUnsaved: true } : {}) } : {}),
  });
}

/** A renewal that failed without a refusal: retried with backoff, until a Bulwark-side failure keeps repeating. */
async function retryFailedRenewal(get: AuthGet, status: number, accountId: string | null, slot: number): Promise<void> {
  // A Bulwark-side failure (500/502) that keeps repeating will not
  // heal by waiting: stop retrying and ask for a fresh sign-in. (#972)
  if (recordPermanentRefreshFailure(status, accountId ?? undefined)) {
    debug.error(`Token refresh failed permanently (${status}) ${MAX_PERMANENT_REFRESH_FAILURES} times - signing out`);
    resetRefreshBackoff(accountId ?? undefined);
    notifySignInAgain();
    const isActive = () => !accountId || accountId === get().activeAccountId;
    if (isActive()) await saveDraftsBeforeExpiry(slot);
    // Another account may have become active while the drafts saved, and
    // removeAccount() on the active account would sign out as if the user asked to.
    if (accountId && !isActive()) {
      void requireAccountSignIn(accountId, get().client).catch((error) => debug.error('Account cleanup failed:', error));
      return;
    }
    notifyParent('sso:session-expired');
    markSessionExpired();
    // An outage on our side says nothing against the mail on this device.
    get().logout({ endProviderSession: false, keepLocalData: true });
    return;
  }
  if (shouldRetryRefresh(get, slot, accountId ?? undefined)) {
    const retryIn = nextRefreshRetrySeconds(accountId ?? undefined);
    debug.error(`Token refresh unavailable (${status}), retrying with backoff`);
    scheduleRefresh(retryIn, () => get().refreshAccessToken({ accountId: accountId ?? undefined }), accountId ?? undefined);
  }
}

export function tokenRefreshActions(set: AuthSet, get: AuthGet): Pick<AuthState, 'refreshAccessToken'> {
  return {
    refreshAccessToken: async (options) => {
      // Every multi-account client and timer passes its own account: renewing
      // the active slot on a background account's behalf would hand that
      // client another account's token (#989).
      const accountId = options?.accountId ?? get().activeAccountId;
      const inFlight = refreshInFlight(accountId);
      if (inFlight) return inFlight;

      // A pop-out is on another window's session: it asks that window first.
      if (isPopoutWindow()) {
        if (!accountId) return null;
        const renewal = renewSharedToken(accountId).finally(() => refreshDone(accountId));
        trackRefresh(accountId, renewal);
        return renewal;
      }

      const account = accountId ? useAccountStore.getState().getAccountById(accountId) : null;
      // Not in the list yet, or no more: slot 0 below would be someone else's.
      if (options?.accountId && !account) return null;
      if (account?.awaitingSignIn) return null;
      // Signed in with a password or a pasted token: there is nothing to renew.
      if (account && account.authMode !== 'oauth') return null;
      // Another tab signed in at another server on the host: its tokens aren't for this page's client.
      const usedServer = accountId ? clients.get(accountId)?.getServerUrl() ?? account?.serverUrl : undefined;
      if (account && usedServer && signedInAtOtherServer(account.id, usedServer)) {
        await leaveLostSlot(get, account);
        return null;
      }
      const accountGeneration = account ? signInGenerations.get(account.id) ?? 0 : 0;
      const slot = account?.cookieSlot ?? 0;
      // The account is being signed out: a renewal now would only undo that.
      if (closingSlots.has(slot)) return null;

      const promise = (async () => {
        try {
          // Default to forcing a genuine refresh: the usual caller was told
          // the current token is unusable (rejected by JMAP, or due for
          // scheduled renewal), so the server-side cache must be skipped.
          // Session restore passes allowCached to reuse a still-valid token.
          const adoptSignIn = account ? adoptSignInOf(account) : null;
          let res = await fetchSlotAccessToken(slot, { force: !options?.allowCached, remember: account?.rememberMe, account });
          // Refused, but another tab may have signed the account in again.
          const elsewhere = account && res.status === 401 ? signInElsewhere(account) : null;
          const session = account && !elsewhere ? await sessionInsteadOfTokens(account, res) : null;
          if (session) res = session;

          // Possibly a long wait for another window's renewal. A slot closing
          // or an account gone by now says nothing about any session, and a
          // refusal mustn't sign out whichever account is active by now.
          const current = account ? useAccountStore.getState().getAccountById(account.id) : null;
          if (closingSlots.has(slot) || (account && (!current || current.awaitingSignIn || current.authMode !== 'oauth'
            || (signInGenerations.get(account.id) ?? 0) !== accountGeneration))) return null;
          const isActive = !accountId || accountId === get().activeAccountId;

          // Another tab signed this account out and somebody else in to its
          // slot: that sign-in is theirs, and this page's list is out of date.
          if (res.status === 409 && (await res.clone().json().catch(() => null))?.error === SLOT_OF_OTHER_ACCOUNT) {
            if (account) await leaveLostSlot(get, account);
            return null;
          }

          if (account && elsewhere) {
            useAccountStore.getState().updateAccount(account.id, elsewhere);
            // Its tokens are in another slot now: the next renewal asks there.
            if (elsewhere.authMode === 'oauth') scheduleRefresh(0, () => get().refreshAccessToken({ accountId: account.id }), account.id);
            else await takeUpNewSignIn(set, get, account);
            return null;
          }
          if (account && session?.ok) {
            await goOnWithSession(account, session);
            await takeUpNewSignIn(set, get, account);
            return null;
          }

          if (!res.ok) {
            // Only a definitive 401 ends the session. Anything else (5xx
            // while the server restarts, proxy errors) is an outage - keep
            // the session and retry shortly so "stay signed in" survives
            // maintenance windows and offline spells.
            if (res.status === 401) await endRefusedSession(get, res, accountId, slot);
            else await retryFailedRenewal(get, res.status, accountId, slot);
            return null;
          }

          const { access_token, expires_in } = await res.json();

          // Signed out while the renewal was in flight: nothing to keep alive.
          if (closingSlots.has(slot)) return null;

          const owner = (accountId ? clients.get(accountId) : undefined) ?? (isActive ? get().client : null);
          owner?.updateAccessToken(access_token, expires_in);
          adoptSignIn?.();

          if (account) {
            await syncStalwartAuthContext(
              account.serverUrl,
              account.username,
              `Bearer ${access_token}`,
              slot,
            );
          }

          if (isActive) {
            set({
              accessToken: access_token,
              tokenExpiresAt: Date.now() + expires_in * 1000,
            });
          }

          resetRefreshBackoff(accountId ?? undefined);
          scheduleRefresh(expires_in, () => get().refreshAccessToken({ accountId: accountId ?? undefined }), accountId ?? undefined);
          if (accountId) void authHooks.onTokenRefresh.emit({ accountId });
          return access_token;
        } catch (error) {
          // Network failure (offline, Wi-Fi switch, server unreachable) -
          // not a rejection. Keep the session and retry with backoff.
          debug.error('Token refresh failed, retrying with backoff:', error);
          if (shouldRetryRefresh(get, slot, accountId ?? undefined)) {
            scheduleRefresh(nextRefreshRetrySeconds(accountId ?? undefined), () => get().refreshAccessToken({ accountId: accountId ?? undefined }), accountId ?? undefined);
          }
          return null;
        } finally {
          refreshDone(accountId);
        }
      })();

      trackRefresh(accountId, promise);

      return promise;
    },
  };
}
