import type { cookies } from 'next/headers';
import { clearSignInStamp, writeSignInStamp } from '@/lib/auth/session-age';
import { sessionCookieName, stalwartAuthContextCookieName } from '@/lib/auth/session-cookie';
import { activeImpersonationGrant } from '@/lib/impersonation/restore';
import { getCookieOptions, getSignInCookieOptions } from '@/lib/oauth/cookie-config';
import { clearCustomUpstream } from '@/lib/oauth/custom-upstream';
import { clearIdToken, storeIdToken } from '@/lib/oauth/end-session';
import { accessTokenCookieName, refreshTokenCookieName, refreshTokenServerCookieName } from '@/lib/oauth/tokens';
import { clearStalwartAuthContextInStore } from '@/lib/stalwart/auth-context';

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
 * Drop what an earlier sign-in left in `slot` (its sign-out may not have
 * reached the server): its tokens, its sign-in context and its remembered
 * session. Every route that signs an account in to a slot calls this before
 * it writes its own cookies, or the server would go on acting as the earlier
 * account. A renewal never does. The id token has a path of its own: the
 * token route replaces it itself (storeIdToken), the others use
 * clearEarlierSignIn.
 */
export function clearSlotSignIn(cookieStore: CookieStore, slot: number): void {
  clearSlotTokenCookies(cookieStore, slot);
  if (cookieStore.get(stalwartAuthContextCookieName(slot))) clearStalwartAuthContextInStore(cookieStore, slot);
  // "Return to my account" only works beside the session of the support
  // sign-in it leads back from (lib/impersonation/restore.ts). That one ends
  // with the browser.
  if (slot === 0 && activeImpersonationGrant(cookieStore)) return;
  if (cookieStore.get(sessionCookieName(slot))) cookieStore.delete(sessionCookieName(slot));
}

function clearSlotTokenCookies(cookieStore: CookieStore, slot: number): void {
  for (const name of [refreshTokenCookieName(slot), refreshTokenServerCookieName(slot), accessTokenCookieName(slot)]) {
    if (cookieStore.get(name)) cookieStore.delete(name);
  }
  clearSignInStamp(cookieStore, slot);
  clearCustomUpstream(cookieStore, slot);
}

/** clearSlotSignIn and the id token, for a route outside /api/auth/token. */
export function clearEarlierSignIn(cookieStore: CookieStore, slot: number, basePath: string | undefined): void {
  clearSlotSignIn(cookieStore, slot);
  // The browser sends this one to the token route only, so whether there is one can't be seen here.
  clearIdToken(cookieStore, slot, basePath);
}

/** Only the tokens and the id token, while another request writes the slot's remembered session. */
export function clearEarlierTokens(cookieStore: CookieStore, slot: number, basePath: string | undefined): void {
  clearSlotTokenCookies(cookieStore, slot);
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
  clearEarlierSignIn(cookieStore, slot, basePath);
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
    cookieStore.delete(serverCookieName);
  }
  storeIdToken(cookieStore, slot, idToken, basePath, [refreshToken, serverId], remember);
}
