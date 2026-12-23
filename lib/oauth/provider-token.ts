import type { cookies } from 'next/headers';
import { decryptSession } from '@/lib/auth/crypto';
import { readSignInStamp } from '@/lib/auth/session-age';
import { sessionCookieName } from '@/lib/auth/session-cookie';
import { getRequiredConfig } from '@/lib/oauth/token-exchange';
import { refreshTokenCookieName } from '@/lib/oauth/tokens';
import { isStalwartApiKey } from '@/lib/stalwart/api-key';

type CookieStore = Awaited<ReturnType<typeof cookies>>;

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/**
 * Whether the identity provider `serverId` signs in at issued the access
 * token in a slot's context, so the token may be shown to that provider. The
 * sign-in recorded it: the slot's sealed stamp (lib/auth/session-age.ts)
 * goes with its refresh token, or with the access token when the provider
 * issued no other. Where the mail server is the provider, a token it issued
 * for a password counts too.
 *
 * Not one the user pasted (it is in the remembered session) or an API key of
 * the mail server: whoever made those, the provider was not part of it.
 */
export function isProviderToken(
  cookieStore: CookieStore,
  login: { slot: number; serverUrl: string; authHeader: string },
  serverId: string | null,
): boolean {
  const token = /^Bearer (\S+)$/.exec(login.authHeader)?.[1];
  if (!token || isStalwartApiKey(token)) return false;
  const sealed = cookieStore.get(sessionCookieName(login.slot))?.value;
  if (sealed && decryptSession(sealed)?.token === token) return false;

  let provider: string | null;
  try {
    provider = originOf(getRequiredConfig(serverId).discoveryUrl);
  } catch {
    // No OAuth client or no server configured: nobody signs in through a provider here.
    return false;
  }
  if (provider && provider === originOf(login.serverUrl)) return true;

  const refreshToken = cookieStore.get(refreshTokenCookieName(login.slot))?.value;
  const stamp = (refreshToken && readSignInStamp(cookieStore, login.slot, refreshToken)) || readSignInStamp(cookieStore, login.slot, token);
  return !!stamp && !stamp.passwordLogin && !stamp.customServer && (stamp.serverId ?? null) === serverId;
}
