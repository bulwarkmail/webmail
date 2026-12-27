import type { JMAPClient } from '@/lib/jmap/client';
import { useAccountStore } from '@/stores/account-store';
import { debug } from '@/lib/debug';
import { getPathPrefix, getLocaleFromPath, replaceWindowLocation } from '@/lib/browser-navigation';
import { isAboutHeader, onLoginNews, tellPasswordRefused, TAB_ID, type LoginNews } from '@/lib/auth/login-news';
import { takeRedirectAfterLogin } from '@/lib/auth/parked-sign-in';
import { slotSignIns, type SlotHolder } from '@/lib/auth/slot-sign-ins';
import { IS_LITE } from '@/lib/lite';
import { requestWindowSession } from '@/lib/popout/channel';
import { isPopoutWindow } from '@/lib/popout/window-role';
import type { AuthSet, AuthGet } from './types';
import { clients } from './connected-clients';
import { endRefusedLogin } from './client-events';
import { getLocaleLoginPath } from './login-redirect';
import { keepsUntickedSignIn, readSlotCredential } from './slot-credentials';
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

/** Logins another tab reported as refused, with the tabs that did. */
const reportedBy = new Map<string, Set<string>>();

/** Logins of which this tab is taking up another tab's sign-in. */
const takingUp = new Map<string, Promise<boolean>>();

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
  if (client && account.authMode === 'basic' && authMode === 'basic') {
    // The same client goes on with the new password: nothing open is lost.
    const read = await readSlotCredential(entry);
    if (!read.credential) {
      if (read.answer.status === 401) return false;
      throw new Error(`The new sign-in could not be read: ${read.answer.status}`);
    }
    const password = read.credential.session?.password;
    if (!password || clients.get(accountId) !== client) return false;
    updateAccount(accountId, { cookieSlot, rememberMe, signedInAt });
    client.updateBasicAuth(password);
    return !client.isPasswordRefused();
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

/** The client of `accountId` stopped because the server refused the password in `header`. */
export async function passwordRefused(set: AuthSet, get: AuthGet, accountId: string, client: JMAPClient, header: string): Promise<void> {
  if (!reportedBy.has(accountId)) await tellPasswordRefused(accountId, header).catch((error) => debug.warn('auth', 'The other tabs could not be told:', error));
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
      if (!(await takeUpSignInOfOtherTab(set, get, accountId)) && stopped()) await endRefusedLogin(accountId, set, get, { says });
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
  if (!client || !(client.isPasswordRefused() || await isAboutHeader(news, own ?? ''))) return;
  const tabs = reportedBy.get(news.accountId) ?? new Set();
  // A tab that only hears of it leaves the message to the one that said so.
  tabs.add(client.isPasswordRefused() ? news.from : '');
  reportedBy.set(news.accountId, tabs);
  if (own) client.refusePassword(own);
  // It has another password by now.
  if (!client.isPasswordRefused()) reportedBy.delete(news.accountId);
}

async function heardSignedIn(set: AuthSet, get: AuthGet, accountId: string): Promise<void> {
  if (isPopoutWindow()) {
    const client = clients.get(accountId);
    if (!client?.isPasswordRefused()) return;
    const answer = await requestWindowSession({ accountId });
    const shared = answer?.sessions.find((session) => session.accountId === accountId);
    if (shared?.authHeader.startsWith('Basic ')) client.replaceAuthHeader(shared.authHeader);
    return;
  }
  const account = useAccountStore.getState().getAccountById(accountId);
  if (!account || !(await signInOfOtherTab(accountId))) return;
  if (!get().isAuthenticated) {
    // Waiting on the plain sign-in page for just this. With a query it is there for something else.
    if (account.awaitingSignIn && window.location.pathname === getLocaleLoginPath() && !window.location.search) {
      replaceWindowLocation(takeRedirectAfterLogin(`${getPathPrefix()}/${getLocaleFromPath()}`));
    }
    return;
  }
  // A login on renewed tokens finds the new sign-in with its next renewal.
  if (account.awaitingSignIn || account.authMode === 'basic') await takeUpSignInOfOtherTab(set, get, accountId);
}

/** Follow what the other tabs say about this tab's logins. */
export function followLoginNews(set: AuthSet, get: AuthGet): () => void {
  return onLoginNews((news) => {
    const heard = news.type === 'password-refused' ? heardRefused(news) : heardSignedIn(set, get, news.accountId);
    void heard.catch((error) => debug.warn('auth', 'Could not follow another tab:', error));
  });
}
