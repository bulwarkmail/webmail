/**
 * JMAP errors carried on a thrown `Error`.
 *
 * A method error or a SetError names what went wrong in its `type`
 * (`overQuota`, `forbidden`, `invalidProperties`, ...) and, for
 * `invalidProperties`, which `properties` the server refused. Callers
 * branch on those instead of parsing the human-readable description, which
 * differs between servers and Stalwart releases.
 */

/** The parts of a JMAP method error or SetError a caller can branch on. */
export interface JmapErrorInfo {
  type?: string;
  description?: string;
  properties?: string[];
  /** Legacy Proxy: why the others can't be told of a change (lib/jmap/not-told.ts). */
  reason?: unknown;
}

export type JmapError = Error & {
  jmapType?: string;
  /** The server's own words for why it refused, when it gave any. */
  jmapDescription?: string;
  jmapProperties?: string[];
  jmapSetError?: boolean;
  jmapFailedIds?: string[];
};

/** An `Error` with `message` that keeps the server's error type and properties. */
export function jmapError(message: string, info?: JmapErrorInfo | null): JmapError {
  const error: JmapError = new Error(message);
  if (info?.type) error.jmapType = info.type;
  if (info?.description) error.jmapDescription = info.description;
  if (info?.properties?.length) error.jmapProperties = [...info.properties];
  return error;
}

/**
 * {@link jmapError} for a SetError: the server looked at one object of a /set
 * call and refused it (`notCreated`, `notUpdated`, `notDestroyed`, RFC 8620
 * §5.3), as opposed to refusing the whole method call. The same type can come
 * either way (`forbidden` is both), and only the SetError says something about
 * that object.
 */
export function jmapSetError(message: string, info?: JmapErrorInfo | null): JmapError {
  const error = jmapError(message, info);
  error.jmapSetError = true;
  return error;
}

/** Whether a thrown value is a SetError (see {@link jmapSetError}). */
export function isJmapSetError(error: unknown): boolean {
  return (error as JmapError | null | undefined)?.jmapSetError === true;
}

/** The JMAP error type a thrown value carries, if any. */
export function jmapErrorType(error: unknown): string | undefined {
  return (error as JmapError | null | undefined)?.jmapType;
}

/** The properties an `invalidProperties` error named, if any. */
export function jmapErrorProperties(error: unknown): string[] {
  return (error as JmapError | null | undefined)?.jmapProperties ?? [];
}

/**
 * The objects a write of several left unchanged, when the error names them: a
 * /set refuses objects one by one and applies the rest. Null when it doesn't
 * say (after a failed request, for one), so any of them may be unchanged.
 */
export function jmapErrorFailedIds(error: unknown): string[] | null {
  return (error as JmapError | null | undefined)?.jmapFailedIds ?? null;
}

/** Milliseconds a Retry-After value asks to wait: delay-seconds or an HTTP date. Undefined when missing or unreadable. */
export function parseRetryAfter(header: string | null | undefined, now: number = Date.now()): number | undefined {
  const value = header?.trim();
  if (!value) return undefined;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const date = Date.parse(value);
  if (Number.isNaN(date)) return undefined;
  return Math.max(0, date - now);
}

export class RateLimitError extends Error {
  retryAfterMs: number;
  /**
   * The answer's Retry-After as sent (null without one); undefined when no
   * request went out because the client was still waiting from an earlier 429.
   */
  retryAfterHeader?: string | null;
  constructor(retryAfterMs: number, retryAfterHeader?: string | null) {
    super('Rate limited by server');
    this.name = 'RateLimitError';
    this.retryAfterMs = retryAfterMs;
    this.retryAfterHeader = retryAfterHeader;
  }

  /** The wait the server asked for, as it said it (retryAfterMs has a cap and a default); undefined when it didn't. */
  askedToWaitMs(): number | undefined {
    return this.retryAfterHeader === undefined ? this.retryAfterMs : parseRetryAfter(this.retryAfterHeader);
  }
}

/** A connect the mail server itself turned away as a whole (AccountUnavailableError), not a proxy in front of it. */
export class LoginTurnedAwayError extends Error {}

/**
 * The mail server refused this login as a whole, with a 403 for the session or
 * the API itself (Stalwart does that for an account deleted while signed in, a
 * credential that was removed, or an address it blocks). Every further request
 * would get the same answer, and a burst of them can get the address banned by
 * a firewall in front of the server, so the client sends no more. A
 * `forbidden` method error inside a 200 answer is something else: one call the
 * login may not make.
 */
export class AccountUnavailableError extends Error {
  constructor() {
    super('The server refused this account');
    this.name = 'AccountUnavailableError';
  }
}

/**
 * Not sent, or refused itself: the server doesn't accept this login's
 * credentials, after a fresh try at the session. Each refused request counts
 * towards the server's ban on failed logins, and a ban locks out everyone
 * behind the same address, so the client stops until the login has another
 * password, or waits when the session itself was still answered.
 */
export class CredentialsRefusedError extends Error {
  constructor() {
    super('The server refused the sign-in');
    this.name = 'CredentialsRefusedError';
  }
}

/**
 * A request produced no response headers within its deadline.
 *
 * `fetch()` has no timeout of its own, and a half-dead connection - the OS or a
 * NAT dropped the socket while the browser still believes it is usable - never
 * rejects. iOS hits this constantly: it freezes a backgrounded tab (and, more
 * aggressively, a home-screen web app), and on resume WebKit reuses pooled
 * connections the network has already torn down. The request bytes leave, the
 * server may even act on them, but the response never comes back. Without a
 * deadline the caller's promise stays pending forever, and whatever waits on
 * it (a send, a save) never finishes.
 */
export class RequestTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Request timed out after ${Math.round(timeoutMs / 1000)}s`);
    this.name = 'RequestTimeoutError';
  }
}

/**
 * A request that waited too long for one of the server's parallel-request
 * slots (RequestSlots) and was never sent. Unlike RequestTimeoutError, the
 * server can't have acted on it: a send that fails this way didn't go out.
 */
export class RequestNotSentError extends Error {
  constructor(waitedMs: number) {
    super(`Request not sent: no free connection to the server within ${Math.round(waitedMs / 1000)}s`);
    this.name = 'RequestNotSentError';
  }
}
