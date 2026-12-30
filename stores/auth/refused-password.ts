import { JMAPClient } from '@/lib/jmap/client';
import { useAccountStore } from '@/stores/account-store';
import { debug } from '@/lib/debug';
import { replaceWindowLocation } from '@/lib/browser-navigation';
import {
  isAboutHeader, LOGIN_CHECK_EVENT, onLoginNews, tellPasswordRefused, tellRefusalChecked, TAB_ID,
  type LoginCheckDetail, type LoginNews, type RefusalResult,
} from '@/lib/auth/login-news';
import { takeRedirectAfterLogin } from '@/lib/auth/parked-sign-in';
import { slotSignIns, type SlotHolder } from '@/lib/auth/slot-sign-ins';
import { CREDENTIALS_REFUSED_CONFIRM_MS } from '@/lib/devices/wipe-state';
import { IS_LITE } from '@/lib/lite';
import { mailServerKey } from '@/lib/offline/state';
import { RateLimitError } from '@/lib/jmap/core/errors';
import type { RefusalInDoubt } from '@/lib/jmap/core/session';
import { requestWindowSession } from '@/lib/popout/channel';
import { isPopoutWindow } from '@/lib/popout/window-role';
import type { AuthSet, AuthGet } from './types';
import { clients } from './connected-clients';
import { endRefusedLogin } from './client-events';
import { getLocaleLoginPath, homeFromLoginPage } from './login-redirect';
import { keepsUntickedSignIn, readSlotCredential } from './slot-credentials';
import { signedInAtOtherServer } from './session-ownership';
import { takeUpNewSignIn } from './token-refresh';

/**
 * A login whose password the server refused. Its client has stopped by itself
 * (refusePassword); here the other tabs hear of it, and the login goes on with
 * a newer sign-in or is asked for a new one.
 */

/**
 * How long the stopped login waits before it ends. The password may be changing
 * in this very moment, in this tab or another: the server has the new one
 * before the page does.
 */
export const PASSWORD_REFUSED_GRACE_MS = 1500;

/** The wait before the server is asked again for a newer sign-in it couldn't hand out. */
const NEW_SIGN_IN_RETRY_MS = 30_000;

/** How much longer a tab waits for the one that asks the server, before it asks itself. */
const OTHER_TAB_ASKS_MS = 10_000;

/** The longest the server is left alone, whatever it asks for: the password may be right. */
const ASK_AGAIN_MAX_MS = 60 * 60_000;

const CHECK_STEP_MS = 500;

/** Tries of a pop-out to get the new password: an old tab may answer before the one that has it. */
const POPOUT_TRIES = 3;

/** What came of the refused logins being looked at once more, as another tab said it. */
const checked = new Map<string, RefusalResult>();

/** Logins another tab reported as refused, with the tabs that did. */
const reportedBy = new Map<string, Set<string>>();

/** Logins of which this tab is taking up another tab's sign-in. */
const takingUp = new Map<string, Promise<boolean>>();

const sameServer = (a: string, b: string) => mailServerKey(a) === mailServerKey(b);

/** What tabs compare: the same name and password at another server on the host is another login. */
const loginAt = (client: JMAPClient, header: string) => (header ? `${mailServerKey(client.getServerUrl())}\n${header}` : '');

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The account's last sign-in, when another tab made it and this tab can read its credentials. */
async function signInOfOtherTab(accountId: string): Promise<SlotHolder | null> {
  // Lite keeps a password with the tab.
  if (IS_LITE) return null;
  const account = useAccountStore.getState().getAccountById(accountId);
  const recorded = slotSignIns().find((entry) => entry.id === accountId);
  if (!account || !recorded?.signInId || recorded.signInId === account.signInId) return null;
  return recorded.rememberMe || await keepsUntickedSignIn() ? recorded : null;
}

async function takeUp(set: AuthSet, get: AuthGet, accountId: string): Promise<boolean> {
  const signIn = await signInOfOtherTab(accountId);
  const { getAccountById, updateAccount } = useAccountStore.getState();
  const account = getAccountById(accountId);
  if (!signIn || !account) return false;
  const { cookieSlot, authMode = account.authMode, rememberMe = account.rememberMe, providerSession, signedInAt } = signIn;
  const client = clients.get(accountId);
  const entry = { ...account, cookieSlot, authMode, rememberMe, providerSession, signedInAt };
  // At another server or under a new username there is nothing to take up on
  // this client, and the entry stays with this client's signInId until the page
  // starts again or a new client is made.
  if (client && account.authMode === 'basic' && authMode === 'basic'
    && !signedInAtOtherServer(accountId, client.getServerUrl())
    && (!signIn.username || signIn.username === client.getUsername())) {
    const read = await readSlotCredential(entry, { adopt: false });
    if (!read.credential) {
      if (read.answer.status === 401) return false;
      throw new Error(`The new sign-in could not be read: ${read.answer.status}`);
    }
    const { session } = read.credential;
    if (!session?.password || clients.get(accountId) !== client) return false;
    if (session.username === client.getUsername() && sameServer(session.serverUrl, client.getServerUrl())) {
      // The same client goes on with the new password: nothing open is lost.
      updateAccount(accountId, { cookieSlot, rememberMe, signedInAt, signInId: signIn.signInId });
      client.updateBasicAuth(session.password);
      return !client.isPasswordRefused();
    }
  }
  updateAccount(accountId, { cookieSlot, authMode, rememberMe, providerSession, signedInAt, awaitingSignIn: false });
  await takeUpNewSignIn(set, get, entry);
  return true;
}

/** Goes on with the sign-in another tab made. False when there is none to go on with. */
function takeUpSignInOfOtherTab(set: AuthSet, get: AuthGet, accountId: string): Promise<boolean> {
  const running = takingUp.get(accountId);
  if (running) return running;
  const run = takeUp(set, get, accountId).finally(() => takingUp.delete(accountId));
  takingUp.set(accountId, run);
  return run;
}

/** Whether the end of this login could delete its data here, which one bad moment of the server mustn't do. */
async function endMayWipe(accountId: string): Promise<boolean> {
  if (IS_LITE) return false;
  // When that can't be told, it might.
  return import('@/lib/device-policy').then((policy) => policy.mayWipeOnForcedSignOut(accountId), () => true);
}

/** How long to leave the server alone: what it asked for, within bounds. */
function askAgainIn(retryAfterMs: number | undefined): number {
  return Math.min(Math.max(retryAfterMs ?? 0, CREDENTIALS_REFUSED_CONFIRM_MS), ASK_AGAIN_MAX_MS);
}

/** One more session request with the refused password, by a client of its own: the stopped one sends nothing. */
async function askOnceMore(client: JMAPClient): Promise<RefusalResult> {
  const once = new JMAPClient(client.getServerUrl(), client.getUsername(), client.getBasicPassword() ?? '');
  try {
    await once.connect();
    return { outcome: 'accepted' };
  } catch (error) {
    if (once.isPasswordRefused()) return { outcome: 'refused' };
    // Going on now would send the password with every request again.
    return { outcome: 'no-answer', askAgainMs: askAgainIn(error instanceof RateLimitError ? error.askedToWaitMs() : undefined) };
  } finally {
    once.disconnect();
  }
}

/** Shows that a new sign-in may be needed whenever somebody comes to look at this tab. Returns how to say it once more. */
function sayLoginCheck(account: string, signIn: () => void, until: AbortSignal): () => void {
  const say = () => {
    if (until.aborted || document.visibilityState === 'hidden') return;
    const detail: LoginCheckDetail = { account, signIn, until };
    window.dispatchEvent(new CustomEvent(LOGIN_CHECK_EVENT, { detail }));
  };
  document.addEventListener('visibilitychange', say, { signal: until });
  say();
  return say;
}

/**
 * The stopped login waits `askAgainMs`, and the server is asked about the
 * password once more: by the tab that `asks`, which tells the others. When it
 * says nothing about it, they wait again. Null when the login has another
 * password by then.
 */
async function confirmRefusal(accountId: string, stopped: () => boolean, client: JMAPClient, asks: boolean, askAgainMs: number): Promise<{ outcome: 'refused' | 'accepted' | 'signing-in'; here: boolean } | null> {
  const account = useAccountStore.getState().getAccountById(accountId);
  const over = new AbortController();
  let signingIn = false;
  const sayAgain = sayLoginCheck(account?.email || account?.username || accountId, () => { signingIn = true; }, over.signal);
  // Should the tab that asks be gone, the others don't all ask at the same moment.
  const askAt = (ms: number) => Date.now() + ms + (asks ? 0 : OTHER_TAB_ASKS_MS * (1 + Math.random()));
  let next = askAt(askAgainMs - PASSWORD_REFUSED_GRACE_MS);
  try {
    while (stopped()) {
      const heard = checked.get(accountId);
      checked.delete(accountId);
      let result = heard;
      if (!result && (signingIn || Date.now() >= next)) {
        result = signingIn ? { outcome: 'signing-in' } : await askOnceMore(client);
        if (!stopped()) return null;
        tellRefusalChecked(accountId, mailServerKey(client.getServerUrl()), result);
      }
      if (result && result.outcome !== 'no-answer') return { outcome: result.outcome, here: !heard };
      if (result) {
        next = askAt(result.askAgainMs);
        sayAgain();
      }
      await wait(CHECK_STEP_MS);
    }
    return null;
  } finally {
    over.abort();
  }
}

/** The server takes the password after all. */
function goOn(get: AuthGet, client: JMAPClient): void {
  client.goOnAfterRefusal();
  if (get().client !== client) return;
  // What failed to load meanwhile.
  void import('@/stores/email-store').then(({ useEmailStore }) => {
    const mail = useEmailStore.getState();
    return Promise.all([mail.fetchMailboxes(client), mail.refreshCurrentMailbox(client)]);
  }).catch((error) => debug.warn('auth', 'Could not load the mail again:', error));
}

async function endOrGoOn(set: AuthSet, get: AuthGet, accountId: string, client: JMAPClient, stopped: () => boolean, says: boolean, inDoubt: RefusalInDoubt | undefined): Promise<void> {
  const mayWipe = await endMayWipe(accountId);
  if (!mayWipe && !inDoubt) {
    if (!stopped()) return;
    // For a tab that is still in doubt.
    tellRefusalChecked(accountId, mailServerKey(client.getServerUrl()), { outcome: 'refused' });
    await endRefusedLogin(accountId, set, get, { says, certain: false });
    return;
  }
  const result = await confirmRefusal(accountId, stopped, client, says, askAgainIn(inDoubt?.retryAfterMs));
  if (!result) return;
  if (result.outcome === 'accepted') {
    goOn(get, client);
    return;
  }
  const signsIn = result.outcome === 'signing-in';
  const username = useAccountStore.getState().getAccountById(accountId)?.username ?? '';
  // Signing in again says nothing for certain about the old password: the data waits for it.
  await endRefusedLogin(accountId, set, get, { says: says && !signsIn, certain: mayWipe && !signsIn });
  // With no other account, the sign-in page comes by itself.
  if (signsIn && result.here && get().isAuthenticated) {
    const target = useAccountStore.getState().getAccountById(accountId)?.awaitingSignIn ? `account=${encodeURIComponent(accountId)}` : `username=${encodeURIComponent(username)}`;
    replaceWindowLocation(`${getLocaleLoginPath()}?mode=add-account&${target}`);
  }
}

/** The client of `accountId` stopped because the server refused the password in `header`. */
export async function passwordRefused(set: AuthSet, get: AuthGet, accountId: string, client: JMAPClient, header: string, inDoubt?: RefusalInDoubt): Promise<void> {
  checked.delete(accountId);
  if (!reportedBy.has(accountId)) await tellPasswordRefused(accountId, loginAt(client, header), inDoubt).catch((error) => debug.warn('auth', 'The other tabs could not be told:', error));
  // The window it was popped out of ends the login, or gives it the new password.
  if (isPopoutWindow()) {
    reportedBy.delete(accountId);
    return;
  }
  await wait(PASSWORD_REFUSED_GRACE_MS);
  // Two tabs refused at the same moment heard of each other by now: one of them says so.
  const says = [...reportedBy.get(accountId) ?? []].every((tab) => TAB_ID < tab);
  const stopped = () => clients.get(accountId) === client && client.isPasswordRefused();
  while (stopped()) {
    try {
      if (!(await takeUpSignInOfOtherTab(set, get, accountId)) && stopped()) await endOrGoOn(set, get, accountId, client, stopped, says, inDoubt);
      break;
    } catch (error) {
      // There is a newer sign-in, and our own server can't hand it out right now.
      debug.warn('auth', `Could not go on with the new sign-in of ${accountId}:`, error);
      await wait(NEW_SIGN_IN_RETRY_MS);
    }
  }
  reportedBy.delete(accountId);
}

async function heardRefused(news: Extract<LoginNews, { type: 'password-refused' }>): Promise<void> {
  const client = clients.get(news.accountId);
  const own = client?.getAuthHeader();
  // This tab was refused itself a moment ago, or holds the same password.
  if (!client || !(client.isPasswordRefused() || await isAboutHeader(news, loginAt(client, own ?? '')))) return;
  // A pop-out says nothing to the user: the main windows settle that among themselves.
  if (news.from) {
    const tabs = reportedBy.get(news.accountId) ?? new Set();
    // A tab that only hears of it leaves the message to the one that said so.
    tabs.add(client.isPasswordRefused() ? news.from : '');
    reportedBy.set(news.accountId, tabs);
  }
  if (own) client.refusePassword(own, news.inDoubt);
  // It has another password by now.
  if (!client.isPasswordRefused()) reportedBy.delete(news.accountId);
}

async function heardSignedIn(set: AuthSet, get: AuthGet, accountId: string): Promise<void> {
  if (isPopoutWindow()) {
    const client = clients.get(accountId);
    if (!client) return;
    for (let i = 0; i < POPOUT_TRIES; i++) {
      if (i > 0) await wait(PASSWORD_REFUSED_GRACE_MS);
      const answer = await requestWindowSession({ accountId });
      const session = answer?.sessions.find((shared) => shared.accountId === accountId);
      if (!session?.authHeader.startsWith('Basic ') || session.authHeader === client.getAuthHeader() || !sameServer(session.serverUrl, client.getServerUrl())) continue;
      client.replaceAuthHeader(session.authHeader);
      if (!client.isPasswordRefused()) return;
    }
    return;
  }
  const account = useAccountStore.getState().getAccountById(accountId);
  if (!account || !(await signInOfOtherTab(accountId))) return;
  if (!get().isAuthenticated) {
    // Waiting on the plain sign-in page for just this. With a query it is there for something else.
    const home = homeFromLoginPage();
    if (account.awaitingSignIn && home && !window.location.search) replaceWindowLocation(takeRedirectAfterLogin(home));
    return;
  }
  // A login on renewed tokens finds the new sign-in with its next renewal.
  if (account.awaitingSignIn || account.authMode === 'basic') await takeUpSignInOfOtherTab(set, get, accountId);
}

/** Follow what the other tabs say about this tab's logins. */
export function followLoginNews(set: AuthSet, get: AuthGet): () => void {
  return onLoginNews((news) => {
    if (news.type === 'refusal-checked') {
      const client = clients.get(news.accountId);
      if (!client || mailServerKey(client.getServerUrl()) !== news.server) return;
      // A pop-out has only stopped, and waits for nothing.
      if (!isPopoutWindow()) checked.set(news.accountId, news.result);
      else if (news.result.outcome === 'accepted') client.goOnAfterRefusal();
      return;
    }
    const heard = news.type === 'password-refused' ? heardRefused(news) : heardSignedIn(set, get, news.accountId);
    void heard.catch((error) => debug.warn('auth', 'Could not follow another tab:', error));
  });
}
