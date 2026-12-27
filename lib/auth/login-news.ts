import { bytesToBase64 } from '@/lib/base64url';
import type { RefusalInDoubt } from '@/lib/jmap/core/session';
import { createListeners } from '@/lib/listeners';
import { isPopoutWindow } from '@/lib/popout/window-role';
import { generateUUID } from '@/lib/uuid';

/**
 * What the tabs of a browser tell each other about their logins: the server
 * refused the password of one, so no tab sends it again, or one has signed in
 * again, so the others go on with that. Without BroadcastChannel each tab
 * finds out for itself.
 */

const CHANNEL = 'bulwark-login-news';

export type LoginNews =
  /**
   * `proof` tells a tab whether it holds the same password, without saying what
   * it is. `from` is empty for a pop-out, which leaves the message to a main window.
   */
  | { type: 'password-refused'; accountId: string; from: string; salt: string; proof: string; inDoubt?: RefusalInDoubt }
  /** What came of a refused login that was looked at once more: see confirmRefusal. `server`: its mailServerKey. */
  | { type: 'refusal-checked'; accountId: string; server: string; result: RefusalResult }
  | { type: 'signed-in'; accountId: string };

/**
 * The server refused it again, takes it after all, or the user is signing in
 * again without waiting. No answer about the password (429, a 5xx, no
 * network) means another wait, of `askAgainMs`.
 */
export type RefusalResult = { outcome: 'refused' | 'accepted' | 'signing-in' } | { outcome: 'no-answer'; askAgainMs: number };

/** This tab's name in the news, to settle which of two that were refused at once says so. */
export const TAB_ID = generateUUID();

/** Told in this tab when a login ended while the app stays open with another one, or its page is held open by an unsaved message. */
export const LOGIN_REFUSED_EVENT = 'bulwark:login-refused';
export interface LoginRefusedDetail {
  account: string;
  /** False when something else says that the account has to sign in again. */
  ended: boolean;
  /** An open message couldn't be saved. */
  draftsUnsaved: boolean;
}

/** Told in this tab while a refused login waits to be looked at once more. */
export const LOGIN_CHECK_EVENT = 'bulwark:login-check';
export interface LoginCheckDetail {
  account: string;
  signIn: () => void;
  /** Aborts when the wait is over. */
  until: AbortSignal;
}

const listeners = createListeners<[LoginNews]>();
let channel: BroadcastChannel | null = null;

function open(): BroadcastChannel | null {
  if (channel || typeof BroadcastChannel === 'undefined') return channel;
  try {
    channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = (event: MessageEvent<LoginNews>) => listeners.notify(event.data);
  } catch {
    channel = null;
  }
  return channel;
}

function post(news: LoginNews): void {
  try {
    open()?.postMessage(news);
  } catch {
    /* channel closed */
  }
}

/** SHA-256 without WebCrypto, which a page on plain http doesn't have. */
async function proofOf(salt: string, header: string): Promise<string> {
  const { sha256 } = await import('@noble/hashes/sha2.js');
  return bytesToBase64(sha256(new TextEncoder().encode(`${salt}\n${header}`)));
}

export async function tellPasswordRefused(accountId: string, header: string, inDoubt?: RefusalInDoubt): Promise<void> {
  const salt = generateUUID();
  post({ type: 'password-refused', accountId, from: isPopoutWindow() ? '' : TAB_ID, salt, proof: await proofOf(salt, header), ...(inDoubt ? { inDoubt } : {}) });
}

/** Whether the news is about the password in `header`. */
export async function isAboutHeader(news: Extract<LoginNews, { type: 'password-refused' }>, header: string): Promise<boolean> {
  return !!header && await proofOf(news.salt, header) === news.proof;
}

export function tellRefusalChecked(accountId: string, server: string, result: RefusalResult): void {
  post({ type: 'refusal-checked', accountId, server, result });
}

export function tellSignedIn(accountId: string): void {
  post({ type: 'signed-in', accountId });
}

export function onLoginNews(listener: (news: LoginNews) => void): () => void {
  open();
  return listeners.subscribe(listener);
}
