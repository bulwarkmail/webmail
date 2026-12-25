import type { cookies } from 'next/headers';
import { clearSignInStamp, writeSignInStamp } from '@/lib/auth/session-age';
import { getCookieOptions, getSignInCookieOptions } from '@/lib/oauth/cookie-config';
import { clearCustomUpstream } from '@/lib/oauth/custom-upstream';
import { clearIdToken, storeIdToken } from '@/lib/oauth/end-session';
import { accessTokenCookieName, refreshTokenCookieName, refreshTokenServerCookieName } from '@/lib/oauth/tokens';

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
 * Drop the token cookies an earlier sign-in left in `slot` (its sign-out may
 * not have reached the server). Every route that signs an account in to a
 * slot calls this before it writes its own cookies, or a renewal could serve
 * the earlier account's token. The id token has a path of its own: the token
 * route replaces it itself (storeIdToken), the others use clearEarlierSignIn.
 */
export function clearSlotTokenCookies(cookieStore: CookieStore, slot: number): void {
  for (const name of [refreshTokenCookieName(slot), refreshTokenServerCookieName(slot), accessTokenCookieName(slot)]) {
    if (cookieStore.get(name)) cookieStore.delete(name);
  }
  clearSignInStamp(cookieStore, slot);
  clearCustomUpstream(cookieStore, slot);
}

/** clearSlotTokenCookies and the id token, for a route outside /api/auth/token. */
export function clearEarlierSignIn(cookieStore: CookieStore, slot: number, basePath: string | undefined): void {
  clearSlotTokenCookies(cookieStore, slot);
  // The browser sends this one to the token route only, so whether there is one can't be seen here.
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
