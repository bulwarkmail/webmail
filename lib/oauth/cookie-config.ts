import { configManager } from '@/lib/admin/config-manager';
import { SESSION_COOKIE_MAX_AGE } from '@/lib/auth/session-cookie';
import { envFlag } from '@/lib/env-flag';

type SameSite = 'lax' | 'none' | 'strict';

export function getCookieOptions() {
  const sameSite = configManager.get<SameSite>('cookieSameSite', 'lax');
  const secure = process.env.COOKIE_SECURE !== undefined
    ? envFlag('COOKIE_SECURE') === true
    : (sameSite === 'none' || process.env.NODE_ENV === 'production');
  return {
    httpOnly: true,
    secure,
    sameSite,
    path: '/',
    maxAge: SESSION_COOKIE_MAX_AGE,
  };
}

/**
 * Options for a sign-in's cookies: kept for 30 days when remembered, without
 * an expiry otherwise, so the browser drops them when its session ends.
 */
export function getSignInCookieOptions(remember: boolean) {
  const { maxAge, ...sessionOptions } = getCookieOptions();
  return remember ? { ...sessionOptions, maxAge } : sessionOptions;
}

interface CookieWriter {
  set(name: string, value: string, options: Partial<ReturnType<typeof getCookieOptions>>): unknown;
}

/**
 * Delete a cookie with the options it is set with. `options` is for a cookie
 * that has others than getCookieOptions; its lifetime doesn't matter here.
 * `Max-Age=0` is shorter than the date the store's own delete sends, which
 * counts where one answer clears many (set-cookie-budget.ts). A route that
 * writes through cookies() passes that store, not `response.cookies`: Next
 * reads the response's own back when it joins the two, without a Max-Age of 0.
 */
export function deleteCookie(
  cookieStore: CookieWriter,
  name: string,
  options: Partial<ReturnType<typeof getCookieOptions>> = getCookieOptions(),
): void {
  cookieStore.set(name, '', { ...options, maxAge: 0 });
}
