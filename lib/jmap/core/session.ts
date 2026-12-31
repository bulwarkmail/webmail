/** Session discovery, authentication, refusal holds and session capabilities. */
import type { PushStreamBudget } from './push-budget';
import type { JmapInterceptor } from './interceptor';
import { DEFAULT_SERVER_QUIRKS, isLoginRefusal, type ServerQuirks } from './server-quirks';
import { RequestSlots, type SlotKind } from './request-slots';

/** Which slot a request takes (RequestSlots). */
export interface SlotRequest {
  kind?: SlotKind;
  signal?: AbortSignal;
  /** Count the wait in the deadline for a kind that doesn't by default. */
  deadlineCountsWait?: boolean;
}
import { AccountUnavailableError, CredentialsRefusedError, RateLimitError, RequestTimeoutError } from './errors';
import {
  CALENDARS_CAPABILITY, CONTACTS_CAPABILITY, FILENODE_CAPABILITY, PRINCIPALS_OWNER_CAPABILITY, SIEVE_CAPABILITY,
  usingCapabilities, type JmapAccount, type JmapMethodCall, type JmapSession,
} from './protocol';

/** What the core takes from the app it runs in. Every hook is optional. */
export interface JmapCoreHooks {
  /** fetch credentials mode for the client's own requests, which carry their own Authorization header. */
  credentials?: RequestCredentials;
  /** The base URL the session is discovered under; the server URL by default. */
  discoveryBase?: (serverUrl: string) => string;
  /** The origin the session's URLs are moved onto; the server URL's own by default. */
  sessionOrigin?: (serverUrl: string) => string;
  /** The URLs the session names, once read. */
  onSession?: (serverUrl: string, urls: { apiUrl: string; downloadUrl: string; uploadUrl?: string; eventSourceUrl?: string }) => void;
  /** Whether a push stream may be held open to this server; polling stands in otherwise. */
  pushStreamAllowed?: (serverUrl: string) => boolean;
  /**
   * Calls `abort` when every connection was closed under the client, so a
   * request that will never settle by itself fails now. Returns the unsubscribe.
   */
  onConnectionsReset?: (abort: () => void) => (() => void) | null | undefined;
  /** The method names of each request, for error reports (nothing else of it). */
  recordCall?: (methods: string[]) => void;
  /** A failed request (its HTTP status) or a refused call (method name and error type). */
  reportFailure?: (failure: { status: number } | { method: string; type: string }) => void;
  /** Rewrites, answers or keeps requests and blobs (an offline mode); see JmapInterceptor. */
  interceptor?: () => JmapInterceptor | null;
  /** Server quirks to turn off (see ServerQuirks); every one is on by default. */
  quirks?: Partial<ServerQuirks>;
  /** Runs before every request to the server and may hold it back; must call `send`. */
  gate?: <T>(methodCalls: JmapMethodCall[], send: () => Promise<T>) => Promise<T>;
  /** Where the core reports what went wrong in the background (keep-alive, unreadable answers). */
  log?: (level: 'error' | 'warn' | 'debug', message: string, ...details: unknown[]) => void;
  /** Retypes a downloaded blob, given the type asked for (a proxy may hand back a generic one). */
  blobType?: (blob: Blob, serverUrl: string, type: string | undefined) => Blob;
  /**
   * The largest blob getBlobsAsBase64 expects, to tell whether many blobs
   * need their sizes asked first. Without it any blob may fill a batch.
   */
  largestBlobBytes?: number;
  /** The page the client runs in: push catches up when it becomes visible or the network returns. */
  page?: PageLifecycle;
  /** A request was not sent because the server asked to wait (at most every RATE_LIMIT_NOTICE_THROTTLE_MS). */
  onRateLimitBlocked?: (retryAfterMs: number) => void;
  /**
   * The session request failed with a status other than 401: an Error to
   * throw instead of the generic one (a server asking for a second factor).
   */
  sessionError?: (response: Response) => Promise<Error | null>;
  /** The push streams this client shares a limit with; the module default otherwise. */
  pushBudget?: PushStreamBudget;
}

/** The API refused a request, and the session URL didn't say whether it was the password (429, a 5xx, no network). */
export interface RefusalInDoubt {
  /** How long it asked to wait; undefined when it didn't say. */
  retryAfterMs?: number;
}

/** What the core needs to know about the page it runs in. */
export interface PageLifecycle {
  /** Whether the page is out of sight, when background polling may pause. */
  isHidden(): boolean;
  /** Calls `listener` when the page becomes visible again; returns the unsubscribe. */
  onVisible(listener: () => void): () => void;
  /** Calls `listener` when the network comes back; returns the unsubscribe. */
  onOnline(listener: () => void): () => void;
}

/**
 * RFC 7617 Basic credentials, UTF-8 encoded (what Stalwart decodes). `btoa`
 * alone is Latin-1: it garbles `ü` and throws on anything past U+00FF, such
 * as an unconverted IDN login or a password with `€` in it.
 */
function basicAuthHeader(username: string, password: string): string {
  const bytes = new TextEncoder().encode(`${username}:${password}`);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return `Basic ${btoa(binary)}`;
}

/** Origin of an absolute URL; null for a relative one or garbage. */
function absoluteOrigin(url: string | undefined): string | null {
  if (!url || !/^https?:\/\//i.test(url)) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/**
 * The cache mode of an authenticated request: 'no-store', except for a POST
 * (an API call or an upload) in Chromium. Chromium keeps no answer to a fetch()
 * POST in its HTTP cache whatever the mode, and any mode but 'default' makes
 * it skip its CORS preflight cache as well, so a JMAP server on another origin
 * was asked OPTIONS before every call: a second round trip each time. Only
 * Chromium exposes navigator.userAgentData; elsewhere a POST keeps 'no-store'.
 */
export function requestCacheMode(method: string | undefined): RequestCache {
  const chromium = typeof navigator !== 'undefined' && 'userAgentData' in navigator;
  return chromium && method?.toUpperCase() === 'POST' ? 'default' : 'no-store';
}

const READ_ONLY_METHOD = /\/(?:get|query|changes|queryChanges|parse)$|^Core\/echo$/;

/**
 * Whether a request may be sent again after the connection failed without
 * an answer. The server may already have acted on it, so only requests that
 * change nothing qualify: GETs, blob uploads (a new upload just yields
 * another blob), and JMAP batches made only of read methods. Anything
 * with a /set, /copy, /import or a submission would be done twice - one
 * Send delivering two messages.
 */
export function isReplaySafeRequest(init?: Parameters<typeof fetch>[1]): boolean {
  const method = (init?.method ?? 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD') return true;
  if (typeof init?.body !== 'string') return init?.body instanceof Blob;
  try {
    const request = JSON.parse(init.body) as { methodCalls?: unknown };
    if (!Array.isArray(request.methodCalls) || request.methodCalls.length === 0) return false;
    return request.methodCalls.every((call) => Array.isArray(call) && typeof call[0] === 'string' && READ_ONLY_METHOD.test(call[0]));
  } catch {
    return false;
  }
}

export abstract class SessionConnection {
  protected abstract startKeepAlive(): void;
  protected abstract stopKeepAlive(): void;
  protected abstract pausePush(): void;
  protected abstract resumePush(): void;
  abstract closePushNotifications(): void;
  abstract ping(): Promise<void>;
  protected abstract setRateLimited(retryAfterMs: number): void;

  /** The server quirks this client works around. */
  protected get quirks(): ServerQuirks {
    return { ...DEFAULT_SERVER_QUIRKS, ...this.hooks.quirks };
  }

  protected static readonly RATE_LIMIT_NOTICE_THROTTLE_MS = 10_000;

  /**
   * How long a request may go without producing response headers. Generous
   * enough that a slow mobile link or a busy server still completes, short
   * enough that a dead connection surfaces as an error the user can retry
   * rather than a permanently spinning UI.
   */
  protected static readonly REQUEST_TIMEOUT_MS = 30_000;

  /** The pause before the one retry of a request the network dropped. */
  static NETWORK_RETRY_DELAY_MS = 1_000;

  /**
   * How long an access token counts as good after the server last accepted
   * it. The keep-alive ping confirms it every 30s while the page is awake,
   * and the refresh timer renews it a minute before it expires.
   */
  protected static readonly AUTH_ACCEPTED_FRESH_MS = 30_000;

  /** Renew this long before the token's stated expiry: clocks differ, and requests take time. */
  protected static readonly TOKEN_EXPIRY_MARGIN_MS = 10_000;

  /**
   * How long nothing is sent after the first refusal. At least
   * the time a caller waits to confirm a refusal, so the one request after
   * it can confirm the refusal.
   */
  static readonly REFUSED_HOLD_MS = 60_000;

  /** Where the doubling hold stops, for a window that doesn't sign out (Lite, a pop-out). */
  static readonly REFUSED_HOLD_MAX_MS = 15 * 60_000;

  protected serverUrl: string;

  protected username: string;

  protected password: string;

  protected authHeader: string;

  protected authMode: 'basic' | 'bearer' = 'basic';

  protected onTokenRefresh?: () => Promise<string | null>;

  /**
   * When the access token is to be renewed before a request (epoch ms): shortly
   * before it runs out, 0 when that isn't known. The refresh timer can't be
   * relied on for this: a backgrounded iOS PWA or a sleeping machine freezes
   * it, and the app wakes with a dead token.
   */
  protected tokenRenewAt = 0;

  /** When the server last answered a request without 401 (epoch ms). */
  protected authAcceptedAt = 0;

  protected apiUrl: string = "";

  protected accountId: string = "";

  protected downloadUrl: string = "";

  protected capabilities: Record<string, unknown> = {};

  /** API requests in flight, held to the session's maxConcurrentRequests. */
  protected readonly requestSlots = new RequestSlots(() => this.getMaxConcurrentRequests());

  protected session: JmapSession | null = null;

  // Set by disconnect() so async callbacks that were already in flight
  // (keep-alive ping, SSE error handlers) cannot revive timers or
  // reconnect after an intentional sign-out.
  protected intentionallyDisconnected = false;

  protected accounts: Record<string, JmapAccount> = {};

  /** The session asked for again after a 401 to a password: whether the server took it. Other requests wait for it. */
  protected passwordCheck: Promise<boolean | RateLimitError> | null = null;

  /** The Authorization header whose password the server refused (refusePassword). */
  protected refusedHeader: string | null = null;

  protected connectionChangeCallback: ((connected: boolean) => void) | null = null;

  protected credentialsRefusedCallback: ((refusedForMs: number, refusedHeader?: string, inDoubt?: RefusalInDoubt) => void) | null = null;

  /** When the server first refused us with no good answer since; 0 when it hasn't. */
  protected refusedSince = 0;

  /** Until when nothing is sent after a refusal (epoch ms), see holdRefusedLogin. */
  protected refusedHoldUntil = 0;

  /** Refusals in a row since the last good answer: each one holds twice as long. */
  protected refusedHolds = 0;

  protected refusedProbeTimer: ReturnType<typeof setTimeout> | null = null;

  /** The server answered 403 for the whole login: nothing more is sent (AccountUnavailableError). */
  protected accessRefused = false;

  protected accessRefusedCallback: (() => void) | null = null;

  protected rateLimitedUntil: number = 0;

  protected rateLimitCallback: ((rateLimited: boolean, retryAfterMs: number) => void) | null = null;

  protected rateLimitTimeout: ReturnType<typeof setTimeout> | null = null;

  protected lastRateLimitNoticeAt: number = 0;

  /**
   * Started without the server: the session comes from the copy kept
   * with the offline data, every request is answered from this device, and
   * nothing goes to the network. Replaced by a real client once the server
   * can be reached again (a reload signs in as usual).
   */
  protected offlineOnly = false;

  constructor(serverUrl: string, username: string, password: string, protected readonly hooks: JmapCoreHooks = {}) {
    this.serverUrl = serverUrl.replace(/\/$/, '');
    this.username = username;
    this.password = password;
    this.authHeader = basicAuthHeader(username, password);
  }

  /** Started offline from the device's copy of the session (fromOfflineSession). */
  isOfflineOnly(): boolean {
    return this.offlineOnly;
  }

  /** The session resource, for a caller to keep (it names the accounts and URLs, no credentials). */
  getSessionSnapshot(): unknown {
    return this.session;
  }

  /** `expiresIn` in seconds, as the token endpoint gives it. Without it, a new token's expiry is unknown. */
  updateAccessToken(token: string, expiresIn?: number): void {
    const header = `Bearer ${token}`;
    if (expiresIn && expiresIn > 0) {
      // A token that lives only seconds would otherwise count as run out the
      // moment it arrives, and every request would renew it again.
      const lifetimeMs = expiresIn * 1000;
      this.tokenRenewAt = Date.now() + lifetimeMs - Math.min(SessionConnection.TOKEN_EXPIRY_MARGIN_MS, lifetimeMs / 2);
    } else if (header !== this.authHeader) this.tokenRenewAt = 0;
    this.authHeader = header;
  }

  /** Whether the access token has run out, or is about to, and can be renewed. */
  protected tokenRunOut(): boolean {
    return this.authMode === 'bearer' && !!this.onTokenRefresh && this.tokenRenewAt > 0
      && Date.now() >= this.tokenRenewAt;
  }

  /**
   * Renews an access token that has run out before a request goes out with it.
   * Waking up, the app sends a burst of requests at once (push catch-up, sync,
   * avatars); each one refused is a 401 in the server's logs, and enough of
   * them in a second gets the address banned by fail2ban or CrowdSec.
   * Concurrent callers share the one renewal (refreshAccessToken).
   */
  protected async renewExpiredToken(): Promise<void> {
    const token = await this.onTokenRefresh?.().catch(() => null);
    if (token) this.updateAccessToken(token);
    // No token (offline, a server error): the request goes out as before and a
    // 401 renews it. Forget the expiry so each request doesn't ask again.
    else this.tokenRenewAt = 0;
  }

  /** Upgrade an existing basic-auth client to bearer-token auth (e.g. after TOTP token exchange). */
  upgradeToBearer(accessToken: string, onRefresh?: () => Promise<string | null>): void {
    this.authMode = 'bearer';
    this.onTokenRefresh = onRefresh;
    this.replaceAuthHeader(`Bearer ${accessToken}`);
  }

  /** Update basic-auth credentials with a new password. */
  updateBasicAuth(newPassword: string): void {
    this.password = newPassword;
    this.replaceAuthHeader(basicAuthHeader(this.username, newPassword));
  }

  /** Another Authorization header for the same login. A client stopped by refusePassword goes on with it. */
  replaceAuthHeader(header: string): void {
    const wasRefused = this.isPasswordRefused();
    this.authHeader = header;
    if (wasRefused && !this.isPasswordRefused()) this.goOnAfterRefusal();
  }

  /** The login has another password, or the server takes the refused one after all. */
  goOnAfterRefusal(): void {
    if (this.refusedHeader === null) return;
    this.refusedHeader = null;
    this.refusedSince = 0;
    if (!this.session || this.intentionallyDisconnected) return;
    this.startKeepAlive();
    this.resumePush();
  }

  /** Empty once the server refused the password: whoever sends requests of their own with it stops as well. */
  getAuthHeader(): string {
    return this.isPasswordRefused() ? '' : this.authHeader;
  }

  /** The server refused this login's password, and nothing is sent with it any more. */
  isPasswordRefused(): boolean {
    return this.refusedHeader !== null && this.refusedHeader === this.authHeader;
  }

  /**
   * The server refused the password in `header`. Every request of the client
   * goes through timedFetch or asks for the header first, and both stop here
   * until the login has another password. Nothing happens for a header that
   * was replaced in the meantime. `inDoubt`: the server gave
   * no answer when it was asked about it, so it may be right after all.
   */
  refusePassword(header: string, inDoubt?: RefusalInDoubt): void {
    if (header !== this.authHeader || this.isPasswordRefused()) return;
    this.refusedHeader = header;
    this.stopKeepAlive();
    this.stopRefusedProbe();
    this.pausePush();
    const now = Date.now();
    if (!this.refusedSince) this.refusedSince = now;
    this.credentialsRefusedCallback?.(now - this.refusedSince, header, inDoubt);
  }

  /** The password of a Basic session, or null for a bearer session. */
  getBasicPassword(): string | null {
    return this.authHeader.startsWith('Basic ') ? this.password : null;
  }

  getServerUrl(): string {
    return this.serverUrl;
  }

  /**
   * `fetch` with a deadline on the response *headers*.
   *
   * The timer is cleared as soon as the fetch settles, so it never touches the
   * body: long-lived streams (SSE) and slow blob transfers keep working once
   * the server has started answering. What it does catch is the stalled case -
   * a connection that accepts the request and then goes silent - which fetch
   * itself would leave pending indefinitely.
   *
   * A caller-supplied `init.signal` still aborts the request (and, for SSE, the
   * stream) at any time; it is chained into the internal controller rather than
   * replaced.
   */
  protected async timedFetch(
    url: string,
    init: Parameters<typeof fetch>[1],
    headers: Record<string, string>,
    timeoutMs: number,
  ): Promise<Response> {
    if (this.isPasswordRefused()) throw new CredentialsRefusedError();
    const controller = new AbortController();
    const external = init?.signal ?? undefined;
    if (external) {
      if (external.aborted) controller.abort(external.reason);
      else external.addEventListener('abort', () => controller.abort(external.reason), { once: true });
    }

    // Tracked separately from the signal: the abort reason is what distinguishes
    // "we gave up" from "the caller cancelled", and callers must be able to tell
    // those apart (a cancelled send is not a failed send).
    let timedOut = false;
    const giveUp = () => {
      timedOut = true;
      // The reason goes on to a body still being read after this returned.
      controller.abort(new RequestTimeoutError(timeoutMs));
    };
    const timer = setTimeout(giveUp, timeoutMs);
    // The desktop app closed its connections, so this will never settle by itself. It's what a
    // deadline running out means: the request may have reached the server, only the answer is
    // lost, and it isn't replayed (authenticatedFetch).
    const stopWatching = this.hooks.onConnectionsReset?.(giveUp);

    try {
      // The browser's cache isn't encrypted, and Stalwart lets it keep a download for a year.
      const cache = requestCacheMode(init?.method);
      const response = await fetch(url, { ...this.withCredentials(init), cache, headers, signal: controller.signal });
      if (stopWatching) setTimeout(stopWatching, timeoutMs);
      return response;
    } catch (error) {
      stopWatching?.();
      if (timedOut) throw new RequestTimeoutError(timeoutMs);
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  /** `fetch` with the session's credentials, deadlines, refusal holds and token renewal. */
  /** On a 429: holds further requests for as long as the server asks (a transfer's own limit holds none) and throws. */
  private throwIfRateLimited(response: Response, transfer?: boolean): void {
    if (response.status !== 429) return;
    const retryAfterMs = SessionConnection.parseRetryAfter(response);
    if (!transfer) this.setRateLimited(retryAfterMs);
    throw new RateLimitError(retryAfterMs, response.headers.get('Retry-After'));
  }

  protected async authenticatedFetch(
    url: string,
    init?: Parameters<typeof fetch>[1],
    opts?: { timeoutMs?: number; transfer?: boolean },
  ): Promise<Response> {
    if (this.accessRefused) throw new AccountUnavailableError();
    if (this.passwordCheck && url !== this.discoveryUrl()) await this.passwordCheck;
    if (this.isPasswordRefused() || Date.now() < this.refusedHoldUntil) throw new CredentialsRefusedError();
    // Short-circuit: if rate-limited, reject immediately without sending a request
    if (!opts?.transfer && this.isRateLimited()) {
      const remaining = this.rateLimitedUntil - Date.now();
      this.notifyRateLimitBlocked(remaining);
      throw new RateLimitError(remaining);
    }

    // Only awaited when there is something to renew, so any other request
    // still starts in the same tick, as callers expect.
    if (this.tokenRunOut()) await this.renewExpiredToken();
    const timeoutMs = opts?.timeoutMs ?? SessionConnection.REQUEST_TIMEOUT_MS;
    const sentAuthHeader = this.authHeader;
    const headers = { ...init?.headers as Record<string, string>, 'Authorization': sentAuthHeader };
    let response: Response;

    try {
      response = await this.timedFetch(url, init, headers, timeoutMs);
    } catch (error) {
      // Network error: retry once after brief delay (transient proxy/connection issues)
      if (this.passwordCheck) throw error;
      // A timeout is NOT retried. The request may well have reached the server
      // and been acted on - only the answer was lost - and these bodies are not
      // idempotent: replaying an EmailSubmission/set would send the mail twice.
      // Surface it instead so the caller can report a failure the user can act on.
      if (error instanceof RequestTimeoutError) throw error;
      // The same holds for a connection that failed after the request was
      // written (a reset, a proxy dropping the response): only a request that
      // changes nothing may be replayed.
      if (!isReplaySafeRequest(init)) throw error;
      // The caller cancelled it: there is nothing to replay.
      if (init?.signal?.aborted) throw error;
      await new Promise(r => setTimeout(r, SessionConnection.NETWORK_RETRY_DELAY_MS));
      response = await this.timedFetch(url, init, headers, timeoutMs);
    }

    // Handle 429 rate limiting - stop immediately, do not retry
    this.throwIfRateLimited(response, opts?.transfer);

    // Only the session and the API URL: an upload or a download may be refused
    // for one account or blob the login can't reach.
    if (response.status === 403 && this.quirks.loginRefusalDocument && (url === this.apiUrl || url === this.discoveryUrl()) && await isLoginRefusal(response)) {
      this.refuseAccess();
      return response;
    }

    let reauthRefused = false;
    if (response.status === 401) {
      if (this.authMode === 'bearer' && this.authHeader !== sentAuthHeader) {
        // Renewed while this request was on its way: the refusal was for the
        // old token. Asking again would only spend another refresh.
        const retryHeaders = { ...init?.headers as Record<string, string>, 'Authorization': this.authHeader };
        response = await this.timedFetch(url, init, retryHeaders, timeoutMs);
        reauthRefused = true;
      } else if (this.authMode === 'bearer' && this.onTokenRefresh) {
        const newToken = await this.onTokenRefresh();
        if (newToken) {
          this.updateAccessToken(newToken);
          const retryHeaders = { ...init?.headers as Record<string, string>, 'Authorization': this.authHeader };
          response = await this.timedFetch(url, init, retryHeaders, timeoutMs);
          // A token issued just now was refused. No new token says nothing:
          // the renewal has its own rules for that.
          reauthRefused = true;
        }
      } else if (this.authMode === 'bearer') {
        // A pasted token: there's nothing to renew it with.
        reauthRefused = true;
      } else if (this.authMode === 'basic' && url !== this.discoveryUrl()) {
        // The JMAP session may have expired, or something behind the server
        // refused this one request: the session URL tells whether it was the
        // password. One replaced while this request was on its way needs no asking.
        const replaced = () => this.authHeader !== sentAuthHeader;
        const answer = replaced() || (!this.isPasswordRefused() && await this.checkPassword());
        // No clear yes (429, a 5xx, no network), and the API's own 401 may be about
        // the password: every further request could be one more wrong try.
        if (answer !== true && url === this.apiUrl && await this.isServersRefusal(response)) {
          this.refusePassword(sentAuthHeader, { retryAfterMs: answer instanceof RateLimitError ? answer.askedToWaitMs() : undefined });
        }
        if (this.isPasswordRefused()) throw new CredentialsRefusedError();
        if (answer === true || replaced()) {
          const retryHeaders = { ...init?.headers as Record<string, string>, 'Authorization': this.authHeader };
          response = await this.timedFetch(url, init, retryHeaders, timeoutMs);
          // An upload or a download may be refused for its own reasons.
          reauthRefused = !replaced() && url === this.apiUrl;
        }
      }
      // The repeated request may be the one the server had enough of.
      this.throwIfRateLimited(response, opts?.transfer);
    }

    // A redirected answer may have lost the Authorization header on the way
    // (Safari, see fetchSessionResponse): it says nothing about the
    // credentials, either way. Counted as accepted, it reset every refusal
    // in WebKit, which then never signed out.
    if (response.redirected) return response;
    if (response.status !== 401) {
      this.authAcceptedAt = Date.now();
      this.refusedSince = 0;
      this.refusedHolds = 0;
    } else if (reauthRefused) {
      await this.noteCredentialsRefused(response);
    }
    return response;
  }

  /**
   * Asks for the session with the password in use. Requests refused at the same
   * time share the one try, since each costs a failed login if the password is
   * wrong. False also when the answer says nothing about it (a 500, no
   * network), and the error itself when the server takes no more tries (429).
   */
  protected checkPassword(): Promise<boolean | RateLimitError> {
    this.passwordCheck ??= this.refreshSession()
      .then(() => {
        this.connectionChangeCallback?.(true);
        return true;
      }, (error: unknown) => (error instanceof RateLimitError ? error : false))
      .finally(() => { this.passwordCheck = null; });
    return this.passwordCheck;
  }

  /** `refusedHeader`: the server refused the password itself (refusePassword). Without it, the refusal has to last to count. */
  onCredentialsRefused(callback: (refusedForMs: number, refusedHeader?: string, inDoubt?: RefusalInDoubt) => void): void {
    this.credentialsRefusedCallback = callback;
  }

  /** Called once, when the server refuses this login as a whole (AccountUnavailableError). */
  onAccessRefused(callback: () => void): void {
    this.accessRefusedCallback = callback;
  }

  isAccessRefused(): boolean {
    return this.accessRefused;
  }

  protected refuseAccess(): void {
    if (this.accessRefused) return;
    this.accessRefused = true;
    this.stopKeepAlive();
    this.closePushNotifications();
    this.accessRefusedCallback?.();
  }

  /**
   * Only the mail server's own refusal counts: JMAP errors are problem documents
   * (RFC 8620 section 3.6.1), and the Legacy Proxy says `{"error":"unauthorized"}`.
   * A proxy or a login page in front of the server answers with something else,
   * and says nothing about these credentials.
   */
  private async isServersRefusal(response: Response): Promise<boolean> {
    const body = await response.clone().json().catch(() => null) as { status?: unknown; error?: unknown } | null;
    return body?.status === 401 || body?.error === 'unauthorized';
  }

  /** A 401 from the session URL itself, to the password in `header`. After a redirect the header may not have arrived. */
  protected async noteSessionRefused(response: Response, header: string): Promise<void> {
    if (this.authMode !== 'basic' || response.status !== 401 || response.redirected) return;
    if (await this.isServersRefusal(response)) this.refusePassword(header);
  }

  protected async noteCredentialsRefused(response: Response): Promise<void> {
    if (!(await this.isServersRefusal(response))) return;
    const now = Date.now();
    if (!this.refusedSince) this.refusedSince = now;
    // Held before the callback: a sign-out from there stops the probe again.
    this.holdRefusedLogin(now);
    this.credentialsRefusedCallback?.(now - this.refusedSince);
  }

  /**
   * After a refusal nothing goes out for a minute, and requests fail here
   * instead (CredentialsRefusedError). Without the hold, every poll and every
   * reopened push stream was refused again, together with two session requests
   * each, and Stalwart banned the address after 30 of them in under a minute.
   * One request after the hold confirms the refusal, for the caller to sign
   * out on, or finds the login accepted again. A window that
   * doesn't sign out asks again after twice as long each time.
   */
  protected holdRefusedLogin(now: number): void {
    const holdMs = Math.min(SessionConnection.REFUSED_HOLD_MS * 2 ** this.refusedHolds, SessionConnection.REFUSED_HOLD_MAX_MS);
    this.refusedHolds++;
    this.refusedHoldUntil = now + holdMs;
    this.stopRefusedProbe();
    // A connect that was refused has nothing to probe: whoever retries it waits too.
    if (!this.apiUrl || this.intentionallyDisconnected) return;
    this.refusedProbeTimer = setTimeout(() => {
      this.refusedProbeTimer = null;
      if (this.intentionallyDisconnected || this.accessRefused) return;
      this.ping().catch(() => {});
    }, holdMs);
  }

  protected stopRefusedProbe(): void {
    if (this.refusedProbeTimer) {
      clearTimeout(this.refusedProbeTimer);
      this.refusedProbeTimer = null;
    }
  }

  /**
   * Fetch the JMAP session, transparently handling servers that redirect
   * /.well-known/jmap to a canonical session URL (e.g. Stalwart → /jmap/session).
   *
   * Safari strips the Authorization header on cross-origin redirects even when
   * the redirect destination is same-origin as the original request, and some
   * reverse-auth proxies (e.g. Pangolin) admit the redirected request via a
   * cookie without the Authorization header. Stalwart responds to an
   * unauthenticated /jmap/session with 200 + empty accounts rather than 401,
   * so the drop is silent and downstream parsing fails with "No mail account
   * found in session".
   *
   * Detect that case (response.redirected, empty accounts, empty username)
   * and retry directly against the final URL so we can re-send Authorization.
   */
  protected async fetchSessionResponse(): Promise<Response> {
    const discoveryUrl = this.discoveryUrl();
    const response = await this.authenticatedFetch(discoveryUrl, { method: 'GET' });
    // A proxy in front of the session URL answers the header-less redirected
    // request with 401 instead of Stalwart's silent 200 - the credentials are
    // fine, Safari just dropped them. Retry the final URL directly.
    if (!this.quirks.retryRedirectedSession) return response;
    if (response.redirected && response.status === 401) return this.resendSessionRequest(response.url);
    if (!response.ok || !response.redirected) return response;

    const peek = await response.clone().json().catch(() => null);
    const hasAccounts = peek && Object.keys(peek.accounts || {}).length > 0;
    const hasUsername = typeof peek?.username === 'string' && peek.username.length > 0;
    if (hasAccounts || hasUsername) return response;

    return this.resendSessionRequest(response.url);
  }

  /**
   * The session request again, straight to the URL the redirect ended at. It
   * is a sign-in like any other: when the server answers it with 429 (Stalwart
   * banning the address), nothing goes out until the wait is over.
   */
  protected async resendSessionRequest(url: string): Promise<Response> {
    const response = await this.timedFetch(url, { method: 'GET', cache: 'no-store' }, { 'Authorization': this.authHeader }, SessionConnection.REQUEST_TIMEOUT_MS);
    this.throwIfRateLimited(response);
    return response;
  }

  protected async refreshSession(): Promise<void> {
    const header = this.authHeader;
    const response = await this.fetchSessionResponse();

    if (!response.ok) {
      await this.noteSessionRefused(response, header);
      throw new Error(`Session refresh failed: ${response.status}`);
    }

    const session = await response.json();
    this.rewriteSessionUrls(session);
    this.session = session;
    this.capabilities = session.capabilities || {};
    this.requestSlots.limitChanged();
    this.apiUrl = session.apiUrl;
    this.downloadUrl = session.downloadUrl;
    this.accounts = session.accounts || {};
  }

  /** The session URL, under the base the discoveryBase hook gives (a desktop shell's route to a plain http server). */
  protected discoveryUrl(): string {
    return `${this.hooks.discoveryBase?.(this.serverUrl) ?? this.serverUrl}/.well-known/jmap`;
  }

  protected rewriteSessionUrl(url: string): string {
    if (!url) return url;
    try {
      const origin = this.hooks.sessionOrigin?.(this.serverUrl) ?? new URL(this.serverUrl).origin;
      if (!/^(https?:)?\/\//i.test(url)) {
        return origin + (url.startsWith('/') ? url : '/' + url);
      }
      const pathStart = url.indexOf('/', url.indexOf('//') + 2);
      return origin + (pathStart === -1 ? '' : url.slice(pathStart));
    } catch {
      return url;
    }
  }

  /**
   * The server names its URLs under the base URL it believes it has, which
   * behind a reverse proxy may not be one the browser can reach, so they are
   * moved onto `serverUrl`'s origin. A URL on another HTTPS origin than the
   * server's own `apiUrl` is one it deliberately hosts elsewhere (Fastmail
   * serves downloads from a separate domain) and is kept.
   */
  protected rewriteSessionUrls(session: JmapSession): void {
    const reportedOrigin = absoluteOrigin(session.apiUrl);
    const rewrite = (url: string): string => {
      const origin = absoluteOrigin(url);
      const hostedElsewhere = !!origin && !!reportedOrigin && origin !== reportedOrigin && origin.startsWith('https:');
      return hostedElsewhere ? url : this.rewriteSessionUrl(url);
    };
    session.apiUrl = this.rewriteSessionUrl(session.apiUrl);
    session.downloadUrl = rewrite(session.downloadUrl);
    if (session.uploadUrl) {
      session.uploadUrl = rewrite(session.uploadUrl);
    }
    if (session.eventSourceUrl) {
      session.eventSourceUrl = rewrite(session.eventSourceUrl);
    }
    // A download or upload origin of its own needs the CORS headers the desktop
    // app adds for this account's servers.
    this.hooks.onSession?.(this.serverUrl, {
      apiUrl: session.apiUrl,
      downloadUrl: session.downloadUrl,
      uploadUrl: session.uploadUrl,
      eventSourceUrl: session.eventSourceUrl,
    });
  }

  getCapabilities(): Record<string, unknown> {
    return this.capabilities;
  }

  hasCapability(capability: string): boolean {
    return capability in this.capabilities;
  }

  /** The value of an account capability (primary account by default). */
  getAccountCapability(capability: string, accountId?: string): unknown {
    const id = accountId || this.accountId;
    return this.session?.accounts?.[id]?.accountCapabilities?.[capability];
  }

  /** Check whether a capability is present on the primary account. */
  hasAccountCapability(capability: string, accountId?: string): boolean {
    const id = accountId || this.accountId;
    const caps = this.session?.accounts?.[id]?.accountCapabilities;
    return !!caps && capability in caps;
  }

  getMaxSizeAttachmentsPerEmail(): number {
    const mail = this.getAccountCapability("urn:ietf:params:jmap:mail") as { maxSizeAttachmentsPerEmail?: number } | undefined;
    return mail?.maxSizeAttachmentsPerEmail || 0;
  }

  getMaxSizeUpload(): number {
    const coreCapability = this.capabilities["urn:ietf:params:jmap:core"] as { maxSizeUpload?: number } | undefined;
    return coreCapability?.maxSizeUpload || 0;
  }

  getMaxCallsInRequest(): number {
    const coreCapability = this.capabilities["urn:ietf:params:jmap:core"] as { maxCallsInRequest?: number } | undefined;
    return coreCapability?.maxCallsInRequest || 50;
  }

  getMaxObjectsInGet(): number {
    const coreCapability = this.capabilities["urn:ietf:params:jmap:core"] as { maxObjectsInGet?: number } | undefined;
    return coreCapability?.maxObjectsInGet || 500;
  }

  getMaxObjectsInSet(): number {
    const coreCapability = this.capabilities["urn:ietf:params:jmap:core"] as { maxObjectsInSet?: number } | undefined;
    return coreCapability?.maxObjectsInSet || 500;
  }

  getMaxConcurrentRequests(): number {
    const coreCapability = this.capabilities["urn:ietf:params:jmap:core"] as { maxConcurrentRequests?: number } | undefined;
    return coreCapability?.maxConcurrentRequests || 4;
  }

  getEventSourceUrl(): string | null {
    if (!this.session) return null;
    // A plain http server in the desktop app shares the app's own origin, on
    // http/1.1 and six sockets, with every window. Push streams pinning those
    // would stall the app, so these accounts poll (setupPushNotifications).
    if (this.hooks.pushStreamAllowed && !this.hooks.pushStreamAllowed(this.serverUrl)) return null;

    // RFC 8620: session root level, with fallback to capabilities for some servers
    const coreCapability = this.session.capabilities?.["urn:ietf:params:jmap:core"] as { eventSourceUrl?: string } | undefined;
    return this.session.eventSourceUrl || coreCapability?.eventSourceUrl || null;
  }

  getAccountId(): string {
    return this.accountId;
  }

  getUsername(): string {
    return this.username || this.session?.accounts?.[this.accountId]?.name || '';
  }

  /** The name the sign-in was made with, or '' for a token, which comes without one. */
  getTypedUsername(): string {
    return this.username;
  }

  // Server-confirmed authenticated login from the JMAP Session object. Use
  // this (not getUsername(), which echoes the constructor arg, nor the
  // sending identity) to verify a slot's token resolved to the expected
  // account.
  getSessionUsername(): string | undefined {
    return this.session?.username;
  }

  supportsEmailSubmission(): boolean {
    return this.hasCapability("urn:ietf:params:jmap:submission");
  }

  supportsQuota(): boolean {
    return this.hasCapability("urn:ietf:params:jmap:quota");
  }

  /**
   * Stalwart keeps vacationresponse in the session-wide capabilities but drops
   * it from the account's own when the user lacks the permission.
   */
  supportsVacationResponse(): boolean {
    return this.accountSupports(this.accountId, "urn:ietf:params:jmap:vacationresponse");
  }

  /**
   * Whether the user may use a capability's methods with an account. The
   * account's own accountCapabilities decide (RFC 8620 s2): a server can
   * advertise a capability while an account has the matching permissions
   * revoked. Some shared accounts list no capabilities at all, so an explicitly
   * shared account (isPersonal === false) with an empty list falls back to the
   * server-wide capability - accountCapabilities is a subset of it.
   */
  accountSupports(accountId: string, capability: string): boolean {
    const account = this.accounts[accountId];
    if (!account) return false;
    const caps = account.accountCapabilities;
    if (caps?.[capability]) return true;
    if (caps && Object.keys(caps).length > 0) return false;
    return account.isPersonal === false && !!this.capabilities?.[capability];
  }

  supportsContacts(accountId?: string): boolean {
    return this.accountSupports(accountId || this.accountId, "urn:ietf:params:jmap:contacts");
  }

  supportsCalendars(accountId?: string): boolean {
    return this.accountSupports(accountId || this.accountId, "urn:ietf:params:jmap:calendars");
  }

  supportsSieve(): boolean {
    return this.hasCapability("urn:ietf:params:jmap:sieve");
  }

  supportsPrincipals(): boolean {
    return this.hasCapability("urn:ietf:params:jmap:principals");
  }

  getSieveAccountId(): string {
    return this.primaryAccountFor(SIEVE_CAPABILITY);
  }

  /** The session's primary account for `capability`, else the mail account. */
  protected primaryAccountFor(capability: string): string {
    return this.session?.primaryAccounts?.[capability] || this.accountId;
  }

  /**
   * The primary account for `capability` first, then every other account
   * that supports it (accountSupports).
   */
  protected capableAccountIds(capability: string, primaryId: string): string[] {
    const accountIds: string[] = [];
    for (const id of Object.keys(this.accounts)) {
      if (id === primaryId) continue;
      if (this.accountSupports(id, capability)) {
        accountIds.push(id);
      }
    }
    return [primaryId, ...accountIds];
  }

  /** `using` for calls on `capability`'s data, with principals:owner where the session advertises it. */
  protected usingWithOwner(capability: string): string[] {
    const using = usingCapabilities(capability);
    if (this.hasCapability(PRINCIPALS_OWNER_CAPABILITY)) {
      using.push(PRINCIPALS_OWNER_CAPABILITY);
    }
    return using;
  }

  getContactsAccountId(): string {
    return this.primaryAccountFor(CONTACTS_CAPABILITY);
  }

  getCalendarsAccountId(): string {
    return this.primaryAccountFor(CALENDARS_CAPABILITY);
  }

  // ─── JMAP FileNode methods (draft-ietf-jmap-filenode) ───

  supportsFiles(accountId?: string): boolean {
    // Gate on the ACCOUNT capability, not the server-wide session capability.
    // A server can advertise urn:ietf:params:jmap:filenode while a specific
    // account has its jmap-file-node-* permissions revoked, in which case the
    // capability is absent from that account's accountCapabilities and every
    // FileNode action fails with an authorization error.
    return this.accountSupports(accountId || this.accountId, "urn:ietf:params:jmap:filenode");
  }

  getFilesAccountId(): string {
    return this.primaryAccountFor(FILENODE_CAPABILITY);
  }

  onConnectionChange(callback: (connected: boolean) => void): void {
    this.connectionChangeCallback = callback;
  }

  onRateLimit(callback: (rateLimited: boolean, retryAfterMs: number) => void): void {
    this.rateLimitCallback = callback;
  }

  isRateLimited(): boolean {
    return Date.now() < this.rateLimitedUntil;
  }

  getRateLimitRemainingMs(): number {
    return Math.max(0, this.rateLimitedUntil - Date.now());
  }

  protected notifyRateLimitBlocked(retryAfterMs: number): void {
    if (!this.hooks.onRateLimitBlocked) return;

    const now = Date.now();
    if ((now - this.lastRateLimitNoticeAt) < SessionConnection.RATE_LIMIT_NOTICE_THROTTLE_MS) {
      return;
    }

    this.lastRateLimitNoticeAt = now;
    this.hooks.onRateLimitBlocked(retryAfterMs);
  }

  protected static parseRetryAfter(response: Response): number {
    const header = response.headers.get('Retry-After');
    if (!header) return 60_000; // default 60s if no header
    const seconds = Number(header);
    if (!Number.isNaN(seconds) && seconds > 0) {
      return Math.min(seconds * 1000, 300_000); // cap at 5 minutes
    }
    // Try HTTP-date format
    const date = Date.parse(header);
    if (!Number.isNaN(date)) {
      const ms = date - Date.now();
      return ms > 0 ? Math.min(ms, 300_000) : 60_000;
    }
    return 60_000;
  }

  /** Runs one request to the server through the `gate` hook, if there is one. */
  protected gated<T>(
    methodCalls: JmapMethodCall[],
    send: (timeoutMs: number) => Promise<T>,
    slot: SlotRequest = {},
  ): Promise<T> {
    // The slot is taken inside the gate: a request the gate holds back must not block one it waits for.
    const inSlot = () => this.inSlot(send, SessionConnection.REQUEST_TIMEOUT_MS, slot);
    return this.hooks.gate ? this.hooks.gate(methodCalls, inSlot) : inSlot();
  }

  /**
   * Runs `send` in one of the slots the server's parallel-request limit
   * allows (RequestSlots, which says whose deadline counts the wait).
   * `send` gets the deadline left for the wire.
   */
  protected inSlot<T>(
    send: (timeoutMs: number) => Promise<T>,
    timeoutMs: number,
    slot: SlotRequest = {},
  ): Promise<T> {
    return this.requestSlots.run((wire) => send(wire ?? timeoutMs), { ...slot, timeoutMs });
  }

  /** `init` with the credentials mode the hooks ask for, unless it names its own. */
  protected withCredentials(init: RequestInit | undefined): RequestInit {
    if (!this.hooks.credentials || init?.credentials) return { ...init };
    return { ...init, credentials: this.hooks.credentials };
  }
}
