import { LoginTurnedAwayError, RateLimitError, RequestTimeoutError } from '@/lib/jmap/core/errors';
import { retryAfterMs } from '@/lib/jmap/core/upload-errors';
import { apiFetch } from '@/lib/browser-navigation';
import { SESSION_TOO_OLD } from '@/lib/session-policy/constants';
import { STALWART_TOO_OLD } from '@/lib/jmap/core/server-floor';
import { IS_LITE } from '@/lib/lite';
import { STORAGE_FULL, STORE_NOT_CLEARED } from '@/lib/offline/state';
import type { ForcedSignOutKind } from '@/lib/offline/credentials-rejected';

/** What a failed sign-in or restore means: which message the login page shows, and whether it was an outage. */

const ERROR_PATTERNS: Array<{ key: string; matches: string[] }> = [
  { key: 'cors_blocked', matches: ['CORS_ERROR'] },
  { key: 'totp_required', matches: ['TOTP_REQUIRED'] },
  { key: 'token_exchange_failed', matches: ['TOKEN_EXCHANGE_FAILED'] },
  { key: 'login_refused', matches: ['LOGIN_REFUSED'] },
  { key: 'primary_sign_in_required', matches: ['PRIMARY_SIGN_IN_REQUIRED'] },
  { key: 'server_too_old', matches: [STALWART_TOO_OLD] },
  { key: 'other_account', matches: ['OTHER_ACCOUNT'] },
  { key: 'name_in_use', matches: ['NAME_IN_USE'] },
  { key: 'not_waiting', matches: ['NOT_WAITING'] },
  { key: 'account_limit', matches: ['Maximum of'] },
  { key: 'store_not_cleared', matches: [STORE_NOT_CLEARED] },
  { key: 'browser_storage_full', matches: [STORAGE_FULL] },
  { key: 'invalid_credentials', matches: ['Invalid username or password', '401', 'Unauthorized'] },
  { key: 'connection_failed', matches: ['network', 'Failed to fetch', 'NetworkError', 'ECONNREFUSED', 'Load failed', 'cancelled'] },
  { key: 'server_error', matches: ['500', '502', '503', '504', 'Internal Server Error', 'Service Unavailable'] },
];

const YEAR_MS = 365 * 24 * 60 * 60_000;

/** A sign-in refused with 429: too many tries. `retryAfter` is the answer's Retry-After, null without one. */
export class TooManyAttemptsError extends Error {
  readonly retryAt: number | null;
  constructor(retryAfter: string | null) {
    super('TOO_MANY_ATTEMPTS');
    const wait = retryAfterMs(retryAfter);
    // Over a year is no time to wait for, and past what a Date can hold.
    this.retryAt = wait && wait <= YEAR_MS ? Date.now() + wait : null;
  }
}

/** When a sign-in is worth another try; undefined for a failure that isn't about too many. */
export function signInRetryAt(error: unknown): number | null | undefined {
  if (error instanceof TooManyAttemptsError) return error.retryAt;
  if (!(error instanceof RateLimitError)) return undefined;
  // Refused by this answer, or not sent because of an earlier one.
  return error.retryAfterHeader === undefined ? Date.now() + error.retryAfterMs : new TooManyAttemptsError(error.retryAfterHeader).retryAt;
}

/** The server's answer to a password + code token login, which ends the sign-in (no Basic fallback). */
export class TokenLoginAnswer extends Error {}

export function classifyLoginError(error: unknown): string {
  if (!(error instanceof Error)) return 'generic';
  if (signInRetryAt(error) !== undefined) return 'too_many_attempts';
  if (error instanceof RequestTimeoutError) return 'connection_failed';
  const msg = error.message;
  for (const { key, matches } of ERROR_PATTERNS) {
    if (matches.some((pattern) => msg.includes(pattern))) return key;
  }
  return 'generic';
}

/** Failures every sign-in path names the same way. */
const SHARED_KEYS = ['too_many_attempts', 'server_too_old', 'other_account', 'name_in_use', 'not_waiting', 'account_limit', 'store_not_cleared', 'browser_storage_full'];

/** The error a redirect or hand-off sign-in keeps: its own message, except for the {@link SHARED_KEYS}. */
export function signInFailureKey(error: unknown): string {
  if (!(error instanceof Error)) return 'generic';
  const key = classifyLoginError(error);
  return SHARED_KEYS.includes(key) ? key : error.message;
}

/**
 * Ask our own backend to try the credentials before the browser does (#969):
 * a password, or the access token of a token login. A wrong password answered
 * straight from the JMAP server arrives as
 * 401 + `WWW-Authenticate: Basic`, which makes the browser open its native
 * login dialog on top of our form when the JMAP server shares our origin
 * (reverse-proxied under the same host). Rejecting wrong credentials via a
 * JSON reply from our origin sidesteps that. Only a definitive
 * `unauthorized` short-circuits; anything else (route missing, backend can't
 * reach the JMAP server, TOTP challenge, ...) falls through to the regular
 * browser-side connect so no deployment loses the ability to log in. A mail
 * server that refuses more tries (429) throws TooManyAttemptsError.
 */
export async function precheckCredentials(
  serverUrl: string,
  credentials: { username: string; password: string } | { token: string },
): Promise<boolean> {
  // App-relative servers (the dev mock) never send a Basic challenge, and the
  // static Lite build has no backend to ask.
  if (IS_LITE || serverUrl.startsWith('/')) return false;
  let needsPrimary = false;
  let tooMany: TooManyAttemptsError | null = null;
  try {
    const res = await apiFetch('/api/auth/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ serverUrl, ...credentials }),
    });
    if (res.status === 403) {
      // A server that is only an extra account, with no other sign-in here (#1687).
      const refusal = await res.json().catch(() => null);
      needsPrimary = refusal?.error === 'primary_sign_in_required';
    }
    if (res.status === 429) tooMany = new TooManyAttemptsError(res.headers.get('Retry-After'));
    else if (!needsPrimary) {
      if (!res.ok) return false;
      const body = await res.json().catch(() => null);
      return body?.result === 'unauthorized';
    }
  } catch {
    return false;
  }
  throw tooMany ?? new Error('PRIMARY_SIGN_IN_REQUIRED');
}

// An auth/session endpoint answered with a server-side error (5xx) - an
// outage, not a rejection of our credentials.
export class TransientAuthError extends Error {
  constructor(message: string, readonly status: number) {
    super(`${message}: ${status}`);
  }
}

/**
 * Whether the web server itself says that a slot's session is over. Only that
 * ends one: a proxy in front of it answers with a page of its own, or with a
 * 404 while the server restarts, and knows nothing about the session.
 */
export async function endsSession(answer: Response): Promise<boolean> {
  if (answer.status !== 401 && answer.status !== 409) return false;
  const body = await answer.clone().json().catch(() => null) as { error?: unknown } | null;
  return typeof body?.error === 'string';
}

// True when a restore/refresh attempt failed because the server could not be
// reached (network error) or gave an answer that says nothing about the login
// (restart, maintenance, a proxy's page). Such failures must keep the account
// and its cookies - "stay signed in" has to survive downtime and offline
// spells. Only a definitive rejection may evict. Mirrors the rate-limit
// carve-out (#104).
export function isTransientAuthError(error: unknown): boolean {
  if (error instanceof TransientAuthError) return true;
  if (error instanceof LoginTurnedAwayError) return false;
  // Not the JSON it should be, or it never ended.
  if (error instanceof SyntaxError) return true;
  if (error instanceof DOMException && error.name === 'AbortError') return true;
  // fetch() rejects with TypeError when the network is unreachable.
  if (error instanceof TypeError) return true;
  // A request that timed out, or a fetch that failed while the no-cors probe
  // got through (connect() reports that as CORS_ERROR, which is also what a
  // load balancer switching origins produces), is an outage too. (#1167)
  if (error instanceof RequestTimeoutError) return true;
  if (error instanceof Error && error.message === 'CORS_ERROR') return true;
  // JMAPClient.connect()/refreshSession() embed the HTTP status in the
  // message. A 401 is about the login, a 402 about its second factor.
  if (error instanceof Error) {
    const m = error.message.match(/(?:Failed to get session|Session refresh failed): (\d{3})/);
    if (m) return m[1] !== '401' && m[1] !== '402';
  }
  return false;
}

/**
 * What a refused renewal says about the login: the server refused it
 * (invalid_grant), or the organisation's session limit was reached, which says
 * nothing about the password. Both sign out and hide the data (noteRefusedLogin).
 * Anything else keeps it the same way with no word to anyone, including a body
 * we can't read.
 */
export async function forcedSignOutOf(res: Response): Promise<ForcedSignOutKind | null> {
  try {
    const { error } = await res.clone().json() as { error?: unknown };
    if (error === 'invalid_grant') return 'refused';
    return error === SESSION_TOO_OLD ? 'session' : null;
  } catch {
    return null;
  }
}
