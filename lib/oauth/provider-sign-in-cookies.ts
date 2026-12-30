import type { cookies } from 'next/headers';
import { writeSignInStamp } from '@/lib/auth/session-age';
import { deleteCookie, getCookieOptions, getSignInCookieOptions } from '@/lib/oauth/cookie-config';
import { storeIdToken } from '@/lib/oauth/end-session';
import { refreshTokenCookieName, refreshTokenServerCookieName } from '@/lib/oauth/tokens';

type CookieStore = Awaited<ReturnType<typeof cookies>>;

export interface ProviderSignIn {
  refreshToken?: string;
  idToken?: string;
  serverId: string | null;
  signedInAt: number;
  remember: boolean;
}

export function writeProviderSignInCookies(
  cookieStore: CookieStore,
  slot: number,
  signIn: ProviderSignIn,
  basePath: string | undefined,
): void {
  const { refreshToken, idToken, serverId, signedInAt, remember } = signIn;
  if (refreshToken) {
    const options = getSignInCookieOptions(remember);
    cookieStore.set(refreshTokenCookieName(slot), refreshToken, options);
    writeSignInStamp(cookieStore, slot, { signedInAt, refreshToken, serverId }, options);
  }
  const serverCookieName = refreshTokenServerCookieName(slot);
  if (serverId) {
    cookieStore.set(serverCookieName, serverId, getCookieOptions());
  } else {
    deleteCookie(cookieStore, serverCookieName);
  }
  storeIdToken(cookieStore, slot, idToken, basePath, [refreshToken, serverId], remember);
}
