import type { cookies } from 'next/headers';
import { clearSignInStamp, writeSignInStamp } from '@/lib/auth/session-age';
import { decryptSession } from '@/lib/auth/crypto';
import { asideSessionCookieName, sessionCookieName, stalwartAuthContextCookieName } from '@/lib/auth/session-cookie';
import { activeImpersonationGrant } from '@/lib/impersonation/restore';
import { deleteCookie, getCookieOptions, getSignInCookieOptions } from '@/lib/oauth/cookie-config';
import { clearCustomUpstream } from '@/lib/oauth/custom-upstream';
import { clearIdToken, storeIdToken } from '@/lib/oauth/end-session';
import { accessTokenCookieName, refreshTokenCookieName, refreshTokenServerCookieName } from '@/lib/oauth/tokens';
import { clearStalwartAuthContextInStore, makeRoomForTokens } from '@/lib/stalwart/auth-context';

type CookieStore = Awaited<ReturnType<typeof cookies>>;

export interface ProviderSignIn {
  accessToken: string;
  refreshToken?: string;
  idToken?: string;
  serverId: string | null;
  signedInAt: number;
  remember: boolean;
}

/**
 * Clear `slot` for a sign-in with tokens. What an earlier sign-in left there
 * (its sign-out may not have reached the server) goes: its tokens and its
 * sign-in context, or the server would go on acting as the earlier account.
 * Its remembered session is set aside, where only a restore of the slot finds
 * it, until the page has connected: the sign-in can still fail, and the slot
 * then keeps the account it had. Every route that issues tokens to a slot
 * calls this before it writes its own cookies; a renewal never does. The id
 * token has a path of its own: the token route replaces it itself
 * (storeIdToken), the others use clearEarlierSignIn. Returns the session set
 * aside: its cookie counts toward the answer's header budget (set-cookie-budget.ts).
 */
export function clearSlotSignIn(cookieStore: CookieStore, slot: number): string | null {
  clearSlotTokenCookies(cookieStore, slot);
  if (cookieStore.get(stalwartAuthContextCookieName(slot))) clearStalwartAuthContextInStore(cookieStore, slot);
  if (holdsSupportSession(cookieStore, slot)) return null;
  const session = cookieStore.get(sessionCookieName(slot))?.value;
  if (!session) return null;
  cookieStore.set(asideSessionCookieName(slot), session, rememberedOptions(session));
  deleteCookie(cookieStore, sessionCookieName(slot));
  return session;
}

/**
 * "Return to my account" only works beside the session of the support
 * sign-in it leads back from (lib/impersonation/restore.ts). That one ends
 * with the browser.
 */
function holdsSupportSession(cookieStore: CookieStore, slot: number): boolean {
  return slot === 0 && !!activeImpersonationGrant(cookieStore);
}

/** The lifetime a session's sign-in asked for. The cookie's own can't be read; one that doesn't say gets the shorter. */
function rememberedOptions(session: string) {
  return getSignInCookieOptions(decryptSession(session)?.remember === true);
}

/** Put the session a token sign-in set aside back in its place, and return it; null when there is none. */
export function takeBackSession(cookieStore: CookieStore, slot: number): string | null {
  const session = cookieStore.get(asideSessionCookieName(slot))?.value;
  if (!session) return null;
  cookieStore.set(sessionCookieName(slot), session, rememberedOptions(session));
  dropAsideSession(cookieStore, slot);
  return session;
}

export function dropAsideSession(cookieStore: CookieStore, slot: number): void {
  if (cookieStore.get(asideSessionCookieName(slot))) deleteCookie(cookieStore, asideSessionCookieName(slot));
}

/** The new sign-in is up: the slot's remembered session is an earlier account's, wherever it is. */
export function dropEarlierSession(cookieStore: CookieStore, slot: number): void {
  dropAsideSession(cookieStore, slot);
  if (holdsSupportSession(cookieStore, slot)) return;
  if (cookieStore.get(sessionCookieName(slot))) deleteCookie(cookieStore, sessionCookieName(slot));
}

function clearSlotTokenCookies(cookieStore: CookieStore, slot: number): void {
  for (const name of [refreshTokenCookieName(slot), refreshTokenServerCookieName(slot), accessTokenCookieName(slot)]) {
    if (cookieStore.get(name)) deleteCookie(cookieStore, name);
  }
  clearSignInStamp(cookieStore, slot);
  clearCustomUpstream(cookieStore, slot);
}

/** clearSlotSignIn and the id token, for a route outside /api/auth/token. */
export function clearEarlierSignIn(cookieStore: CookieStore, slot: number, basePath: string | undefined): string | null {
  const aside = clearSlotSignIn(cookieStore, slot);
  // The browser sends this one to the token route only, so whether there is one can't be seen here.
  clearIdToken(cookieStore, slot, basePath);
  return aside;
}

/**
 * For a sign-in with a password or a pasted token, which has no tokens of its
 * own: all an earlier one left but the context and the remembered session,
 * which the caller writes anew or drops.
 */
export function clearEarlierTokens(cookieStore: CookieStore, slot: number, basePath: string | undefined): void {
  clearSlotTokenCookies(cookieStore, slot);
  dropAsideSession(cookieStore, slot);
  clearIdToken(cookieStore, slot, basePath);
}

export function writeProviderSignInCookies(
  cookieStore: CookieStore,
  slot: number,
  signIn: ProviderSignIn,
  basePath: string | undefined,
): void {
  const { accessToken, refreshToken, idToken, serverId, signedInAt, remember } = signIn;
  const options = getSignInCookieOptions(remember);
  const aside = clearEarlierSignIn(cookieStore, slot, basePath);
  if (refreshToken) {
    cookieStore.set(refreshTokenCookieName(slot), refreshToken, options);
    writeSignInStamp(cookieStore, slot, { signedInAt, refreshToken, serverId }, options);
  } else {
    writeSignInStamp(cookieStore, slot, { signedInAt, refreshToken: accessToken, idToken, serverId }, options);
  }
  const serverCookieName = refreshTokenServerCookieName(slot);
  if (serverId) {
    cookieStore.set(serverCookieName, serverId, getCookieOptions());
  } else {
    deleteCookie(cookieStore, serverCookieName);
  }
  storeIdToken(cookieStore, slot, idToken, basePath, [refreshToken, serverId, aside], remember);
  makeRoomForTokens(cookieStore, slot, [refreshToken, serverId, aside]);
}
