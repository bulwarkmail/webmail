import type { cookies } from 'next/headers';
import { decryptPayload, encryptPayload } from '@/lib/auth/crypto';
import { deleteCookie, getCookieOptions } from '@/lib/oauth/cookie-config';

type CookieStore = Awaited<ReturnType<typeof cookies>>;

/**
 * The cookie that holds an SSO sign-in between /api/auth/sso/start and the
 * completion routes: state, PKCE verifier, redirect URI, slot, and for a
 * step-up `purpose: 'reauth'`. Sealed for the 'sso-pending' purpose.
 */
export const SSO_PENDING_COOKIE = 'sso_pending';

/** How long a started sign-in may take, in seconds. */
const SSO_PENDING_MAX_AGE = 5 * 60;

export function writeSsoPending(cookieStore: CookieStore, pending: Record<string, unknown>): void {
  cookieStore.set(SSO_PENDING_COOKIE, encryptPayload(pending, 'sso-pending'), {
    ...getCookieOptions(),
    maxAge: SSO_PENDING_MAX_AGE,
  });
}

export function clearSsoPending(cookieStore: CookieStore): void {
  deleteCookie(cookieStore, SSO_PENDING_COOKIE);
}

/**
 * The pending sign-in: undefined when there is no cookie, null when it
 * doesn't open. Leaves the cookie alone; each route decides when it goes.
 */
export function readSsoPending(cookieStore: CookieStore): Record<string, unknown> | null | undefined {
  const sealed = cookieStore.get(SSO_PENDING_COOKIE)?.value;
  if (!sealed) return undefined;
  return decryptPayload(sealed, 'sso-pending');
}

/** Whether a pending sign-in is older than it may be (or doesn't say when it started). */
export function ssoPendingExpired(pending: Record<string, unknown>): boolean {
  const createdAt = pending.created_at as number;
  return !createdAt || Date.now() - createdAt > SSO_PENDING_MAX_AGE * 1000;
}
