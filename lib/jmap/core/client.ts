/**
 * The JMAP client core (RFC 8620): the session, authentication, requests
 * with their limits and retries, refusals and rate limits, capabilities, and
 * push (EventSource, or polling where there is none).
 *
 * It knows nothing about the app around it. What it needs from there comes
 * in as hooks (JmapCoreHooks): how to reach the server from a desktop shell,
 * error reporting, offline answers, and a gate in front of requests.
 */
import { batched, batchedBySize } from './request-limits';
import { BLOB_BATCH_BYTES, BLOB_CAPABILITY, BLOB_LARGE_BYTES, type BlobBatch } from './blobs';
import { markUploadRefused, uploadRefusedError } from './upload-errors';
import type { JmapTransport } from './transport';
import { DEFAULT_PUSH_STREAM_BUDGET, type PushStreamBudget, type PushStreamHolder } from './push-budget';
import { downloadNameSegment } from './download-name';
import { answerAt, methodErrorOf, resultOf } from './calls';
import { AccountUnavailableError, CredentialsRefusedError, jmapError, RateLimitError, RequestTimeoutError } from './errors';
import { isNetworkFailure, OfflineUnavailableError, type OfflineHooks } from './offline';
import { standInsIn, withRealIds, withStandInsBack } from './stand-in-ids';
import {
  CALENDARS_CAPABILITY, CONTACTS_CAPABILITY, FILENODE_CAPABILITY, PRINCIPALS_OWNER_CAPABILITY, SIEVE_CAPABILITY, SUBMISSION_CAPABILITY,
  CORE_CAPABILITY, MAIL_CAPABILITY, usingCapabilities,
  type AccountStates, type JmapAccount, type JmapMethodCall, type JmapMethodResponse, type JmapResponse, type JmapSession, type StateChange,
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
  /** Offline mode: answers from the device when the server can't be reached. */
  offline?: () => OfflineHooks | null;
  /** Runs before every request to the server and may hold it back; must call `send`. */
  gate?: <T>(methodCalls: JmapMethodCall[], send: () => Promise<T>) => Promise<T>;
  /** Where the core reports what went wrong in the background (keep-alive, unreadable answers). */
  log?: (level: 'error' | 'warn' | 'debug', message: string, ...details: unknown[]) => void;
  /** Retypes a downloaded blob, given the type asked for (a proxy may hand back a generic one). */
  blobType?: (blob: Blob, serverUrl: string, type: string | undefined) => Blob;
  /** A blob that only exists on this device (attached offline), never downloaded. */
  isDeviceBlob?: (blobId: string) => boolean;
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
 * Statuses that are part of normal operation: an expired token (refreshed
 * by the caller) and Stalwart's concurrency limit (retried above).
 */
const UNREPORTED_STATUSES = new Set([401, 429]);

/**
 * Method errors that are answers, not failures: the client resyncs, pages
 * again or asks again with the new state.
 */
const UNREPORTED_METHOD_ERRORS = new Set(['cannotCalculateChanges', 'anchorNotFound', 'stateMismatch', 'tooManyChanges']);

/** Report each `["error", {type}]` answer by method name and type. */
function reportMethodErrors(methodCalls: JmapMethodCall[], response: JmapResponse, report: NonNullable<JmapCoreHooks['reportFailure']>): void {
  for (const [name, result, callId] of response?.methodResponses ?? []) {
    if (name !== 'error') continue;
    const type = (result as { type?: unknown } | undefined)?.type;
    if (typeof type !== 'string' || UNREPORTED_METHOD_ERRORS.has(type)) continue;
    const method = methodCalls.find((call) => call[2] === callId)?.[0] ?? 'Unknown/method';
    report({ method, type });
  }
}

/**
 * A 403 that refuses this login for good: Stalwart's problem document for a
 * deleted account or a removed credential. Its IP block answers with the bare
 * reason phrase as the detail and lifts again, and a gateway's JSON 403 isn't
 * a problem document, so neither stops the client.
 */
async function isLoginRefusal(response: Response): Promise<boolean> {
  if (!(response.headers.get('content-type') ?? '').toLowerCase().includes('problem+json')) return false;
  const body = await response.clone().json().catch(() => null) as { status?: unknown; detail?: unknown } | null;
  return body?.status === 403 && typeof body.detail === 'string' && body.detail !== 'Forbidden';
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

const SUBMISSION_USING = [CORE_CAPABILITY, MAIL_CAPABILITY, SUBMISSION_CAPABILITY] as const;

/**
 * RFC 8620 §3.6.1 limit error naming the server's parallel-request ceiling.
 * Stalwart refuses the surplus of a burst with 400 jmap:error:limit /
 * maxConcurrentRequests BEFORE any method runs, so the request is safe to
 * replay - even a /set.
 */
export function isConcurrentRequestRefusal(status: number, body: string): boolean {
  if (status !== 400) return false;
  try {
    const parsed = JSON.parse(body) as { type?: unknown; limit?: unknown } | null;
    return parsed?.type === 'urn:ietf:params:jmap:error:limit' && parsed?.limit === 'maxConcurrentRequests';
  } catch {
    return false;
  }
}

/** Base back-off per attempt when the server refuses a request for being one too many in parallel. */
const CONCURRENT_REQUEST_RETRY_DELAYS_MS = [200, 400, 800];

function hasSubmissionMethod(methodCalls: JmapMethodCall[]): boolean {
  return methodCalls.some(([method]) => method.startsWith('Identity/') || method.startsWith('EmailSubmission/'));
}

const GATEWAY_STATUSES = new Set([502, 503, 504]);

export class JmapCore {
  protected static readonly RATE_LIMIT_TOAST_THROTTLE_MS = 10_000;

  /**
   * How long a request may go without producing response headers. Generous
   * enough that a slow mobile link or a busy server still completes, short
   * enough that a dead connection surfaces as an error the user can retry
   * rather than a permanently spinning UI.
   */
  protected static readonly REQUEST_TIMEOUT_MS = 30_000;

  /**
   * Blob transfers answer only once the payload has moved, so a large
   * attachment on a slow uplink legitimately outlives the normal deadline.
   */
  protected static readonly TRANSFER_TIMEOUT_MS = 300_000;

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
   * CREDENTIALS_REFUSED_CONFIRM_MS (lib/devices/wipe-state.ts), so the one
   * request after it can confirm the refusal and sign out.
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

  /**
   * Gives a new password when the server stops taking the current one, for a
   * login whose password goes stale by itself (one with a one-time code).
   */
  protected passwordRenewal: (() => Promise<string | null>) | null = null;

  protected apiUrl: string = "";

  protected accountId: string = "";

  protected downloadUrl: string = "";

  protected capabilities: Record<string, unknown> = {};

  protected session: JmapSession | null = null;

  protected lastPingTime: number = 0;

  protected pingInterval: NodeJS.Timeout | null = null;

  // Set by disconnect() so async callbacks that were already in flight
  // (keep-alive ping, SSE error handlers) cannot revive timers or
  // reconnect after an intentional sign-out (#588).
  protected intentionallyDisconnected = false;

  // Consecutive keep-alive failures; failed pings skip upcoming ticks
  // (30s -> 1m -> 2m -> ~5m) instead of hammering a down server (#588).
  protected pingFailureCount = 0;

  protected pingSkipRemaining = 0;

  protected accounts: Record<string, JmapAccount> = {};

  protected eventSource: EventSource | null = null;

  protected stateChangeCallback: ((change: StateChange) => void) | null = null;

  protected lastStates: AccountStates = {};

  protected reconnecting = false;

  protected connectionChangeCallback: ((connected: boolean) => void) | null = null;

  protected credentialsRefusedCallback: ((refusedForMs: number) => void) | null = null;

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

  protected rateLimitTimeout: NodeJS.Timeout | null = null;

  protected lastRateLimitNoticeAt: number = 0;

  /**
   * Started without the server (#523): the session comes from the copy kept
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
    this.pushBudget = hooks.pushBudget ?? DEFAULT_PUSH_STREAM_BUDGET;
    this.transport = {
      // Only the arguments the caller gave, as a direct call would pass them.
      request: (...args) => this.request(...args),
      upload: (accountId, body, contentType) => {
        const template = this.session?.uploadUrl;
        if (!template) throw new Error('Upload URL not available');
        return this.authenticatedFetch(template.replace('{accountId}', encodeURIComponent(accountId)), {
          method: 'POST',
          headers: { 'Content-Type': contentType },
          body,
        });
      },
      download: (accountId, blobId, name, type) => this.authenticatedFetch(this.getBlobDownloadUrl(blobId, name, type, accountId), {}),
      accountFor: (capability) => this.primaryAccountFor(capability),
      account: (accountId) => this.accounts[accountId],
      hasCapability: (capability) => this.hasCapability(capability),
      limits: () => ({
        maxCallsInRequest: this.getMaxCallsInRequest(),
        maxObjectsInGet: this.getMaxObjectsInGet(),
        maxObjectsInSet: this.getMaxObjectsInSet(),
        maxSizeUpload: this.getMaxSizeUpload(),
        maxConcurrentRequests: this.getMaxConcurrentRequests(),
      }),
    };
  }

  /**
   * A client that signs in with an access token. `onTokenRefresh` gets a new
   * one when it runs out; `expiresIn` (seconds, as the token endpoint gives
   * it) says when.
   */
  static withBearer<T extends JmapCore>(
    this: new (serverUrl: string, username: string, password: string) => T,
    serverUrl: string,
    accessToken: string,
    username: string,
    onTokenRefresh?: () => Promise<string | null>,
    expiresIn?: number,
  ): T {
    const client = new this(serverUrl, username, '');
    client.authMode = 'bearer';
    client.onTokenRefresh = onTokenRefresh;
    client.updateAccessToken(accessToken, expiresIn);
    return client;
  }

  /**
   * A client on a credential another holder already has (a pop-out window):
   * the Authorization header as it sends it, whatever kind it is.
   */
  static withSharedAuth<T extends JmapCore>(
    this: new (serverUrl: string, username: string, password: string) => T,
    serverUrl: string,
    username: string,
    authHeader: string,
    onTokenRefresh?: () => Promise<string | null>,
  ): T {
    const client = new this(serverUrl, username, '');
    client.authHeader = authHeader;
    if (authHeader.startsWith('Bearer ')) {
      client.authMode = 'bearer';
      client.onTokenRefresh = onTokenRefresh;
    }
    return client;
  }

  /** Started offline from the device's copy of the session (fromOfflineSession). */
  isOfflineOnly(): boolean {
    return this.offlineOnly;
  }

  /** The session resource, for offline mode to keep (it names the accounts and URLs, no credentials). */
  getBlobDownloadUrl(blobId: string, name?: string, type?: string, accountId?: string): string {
    if (!this.downloadUrl) {
      throw new Error('Download URL not available. Please reconnect.');
    }

    // RFC 6570 level 1 URI template expansion. Blobs are scoped per account,
    // so a caller fetching a blob from a delegated/shared account must pass
    // that owner's accountId rather than defaulting to the primary one.
    return this.downloadUrl
      .replace('{accountId}', encodeURIComponent(accountId || this.accountId))
      .replace('{blobId}', encodeURIComponent(blobId))
      .replace('{name}', encodeURIComponent(downloadNameSegment(name)))
      .replace('{type}', encodeURIComponent(type || 'application/octet-stream'));
  }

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
      this.tokenRenewAt = Date.now() + lifetimeMs - Math.min(JmapCore.TOKEN_EXPIRY_MARGIN_MS, lifetimeMs / 2);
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
   * them in a second gets the address banned by fail2ban or CrowdSec (#1720).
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
    this.authHeader = `Bearer ${accessToken}`;
    this.onTokenRefresh = onRefresh;
  }

  /**
   * For a Basic login whose password expires by itself: when the session is
   * refused, `renewal` gives the next password (null: none), and the request
   * is sent once more with it. Such a password's refusal never counts as the
   * login being refused (noteCredentialsRefused).
   */
  renewPasswordWith(renewal: (() => Promise<string | null>) | null): void {
    this.passwordRenewal = renewal;
  }

  /** Update basic-auth credentials with a new password. */
  updateBasicAuth(newPassword: string): void {
    this.password = newPassword;
    this.authHeader = basicAuthHeader(this.username, newPassword);
  }

  getAuthHeader(): string {
    return this.authHeader;
  }

  /**
   * The password of a plain Basic session, or null for a bearer session and
   * for one whose password expires (renewPasswordWith).
   */
  getBasicPassword(): string | null {
    return this.authHeader.startsWith('Basic ') && !this.passwordRenewal ? this.password : null;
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
      const response = await fetch(url, { ...this.withCredentials(init), cache: 'no-store', headers, signal: controller.signal });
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
  protected async authenticatedFetch(
    url: string,
    init?: Parameters<typeof fetch>[1],
    opts?: { timeoutMs?: number; transfer?: boolean },
  ): Promise<Response> {
    if (this.accessRefused) throw new AccountUnavailableError();
    if (Date.now() < this.refusedHoldUntil) throw new CredentialsRefusedError();
    // Short-circuit: if rate-limited, reject immediately without sending a request
    if (!opts?.transfer && this.isRateLimited()) {
      const remaining = this.rateLimitedUntil - Date.now();
      this.notifyRateLimitBlocked(remaining);
      throw new RateLimitError(remaining);
    }

    // Only awaited when there is something to renew, so any other request
    // still starts in the same tick, as callers expect.
    if (this.tokenRunOut()) await this.renewExpiredToken();
    const timeoutMs = opts?.timeoutMs ?? JmapCore.REQUEST_TIMEOUT_MS;
    const sentAuthHeader = this.authHeader;
    const headers = { ...init?.headers as Record<string, string>, 'Authorization': sentAuthHeader };
    let response: Response;

    try {
      response = await this.timedFetch(url, init, headers, timeoutMs);
    } catch (error) {
      // Network error: retry once after brief delay (transient proxy/connection issues)
      if (this.reconnecting) throw error;
      // A timeout is NOT retried. The request may well have reached the server
      // and been acted on - only the answer was lost - and these bodies are not
      // idempotent: replaying an EmailSubmission/set would send the mail twice.
      // Surface it instead so the caller can report a failure the user can act on.
      if (error instanceof RequestTimeoutError) throw error;
      // The same holds for a connection that failed after the request was
      // written (a reset, a proxy dropping the response): only a request that
      // changes nothing may be replayed.
      if (!isReplaySafeRequest(init)) throw error;
      await new Promise(r => setTimeout(r, 1000));
      response = await this.timedFetch(url, init, headers, timeoutMs);
    }

    // Handle 429 rate limiting - stop immediately, do not retry
    if (response.status === 429) {
      const retryAfterMs = JmapCore.parseRetryAfter(response);
      if (!opts?.transfer) this.setRateLimited(retryAfterMs);
      throw new RateLimitError(retryAfterMs, response.headers.get('Retry-After'));
    }

    // Only the session and the API URL: an upload or a download may be refused
    // for one account or blob the login can't reach.
    if (response.status === 403 && (url === this.apiUrl || url === this.discoveryUrl()) && await isLoginRefusal(response)) {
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
      } else if (this.authMode === 'basic' && !this.reconnecting && url !== this.discoveryUrl()) {
        // JMAP session may have expired - re-establish and retry once
        this.reconnecting = true;
        try {
          await this.refreshSession();
          this.connectionChangeCallback?.(true);
          const retryHeaders = { ...init?.headers as Record<string, string>, 'Authorization': this.authHeader };
          response = await this.timedFetch(url, init, retryHeaders, timeoutMs);
          reauthRefused = true;
        } catch (refreshError) {
          // A 500 or a broken connection on the way says nothing against the
          // password. Only the session URL's own 401 does.
          reauthRefused = refreshError instanceof Error && refreshError.message === 'Session refresh failed: 401';
          // Session refresh failed - a password that expires gets renewed once.
          if (this.passwordRenewal) {
            try {
              const renewed = await this.passwordRenewal();
              if (renewed) {
                this.updateBasicAuth(renewed);
                await this.refreshSession();
                this.connectionChangeCallback?.(true);
                const retryHeaders = { ...init?.headers as Record<string, string>, 'Authorization': this.authHeader };
                response = await this.timedFetch(url, init, retryHeaders, timeoutMs);
              }
            } catch {
              // The renewed password failed too - return the original 401.
            }
          }
        } finally {
          this.reconnecting = false;
        }
      }
    }

    // A redirected answer may have lost the Authorization header on the way
    // (Safari, see fetchSessionResponse): it says nothing about the
    // credentials, either way. Counted as accepted, it reset every refusal
    // in WebKit, which then never signed out (#1966).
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

  onCredentialsRefused(callback: (refusedForMs: number) => void): void {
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
   * (RFC 8620 section 3.6.1). A proxy or a login page in front of the server
   * answers with something else, and says nothing about these credentials.
   * A password that goes stale by itself never counts.
   */
  protected async noteCredentialsRefused(response: Response): Promise<void> {
    if (this.passwordRenewal) return;
    const body = await response.clone().json().catch(() => null) as { status?: unknown } | null;
    if (body?.status !== 401) return;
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
   * each, and Stalwart banned the address after 30 of them in under a minute
   * (#1966). One request after the hold confirms the refusal, which signs out
   * (stores/auth-store.ts), or finds the login accepted again. A window that
   * doesn't sign out asks again after twice as long each time.
   */
  protected holdRefusedLogin(now: number): void {
    const holdMs = Math.min(JmapCore.REFUSED_HOLD_MS * 2 ** this.refusedHolds, JmapCore.REFUSED_HOLD_MAX_MS);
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
    // fine, Safari just dropped them. Retry the final URL directly. (#892)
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
   * banning the address), nothing goes out until the wait is over (#1966).
   */
  protected async resendSessionRequest(url: string): Promise<Response> {
    const response = await fetch(url, this.withCredentials({
      method: 'GET',
      cache: 'no-store',
      headers: { 'Authorization': this.authHeader },
    }));
    if (response.status === 429) {
      const retryAfterMs = JmapCore.parseRetryAfter(response);
      this.setRateLimited(retryAfterMs);
      throw new RateLimitError(retryAfterMs, response.headers.get('Retry-After'));
    }
    return response;
  }

  protected async refreshSession(): Promise<void> {
    const response = await this.fetchSessionResponse();

    if (!response.ok) {
      throw new Error(`Session refresh failed: ${response.status}`);
    }

    const session = await response.json();
    this.rewriteSessionUrls(session);
    this.session = session;
    this.capabilities = session.capabilities || {};
    this.apiUrl = session.apiUrl;
    this.downloadUrl = session.downloadUrl;
    this.accounts = session.accounts || {};
  }

  async connect(): Promise<void> {
    if (this.offlineOnly) throw new OfflineUnavailableError();
    this.intentionallyDisconnected = false;
    const sessionUrl = this.discoveryUrl();

    try {
      const sessionResponse = await this.fetchSessionResponse();

      if (!sessionResponse.ok) {
        if (sessionResponse.status === 401) {
          // A token's refusal was counted on the way here, if it counts at all.
          if (this.authMode === 'basic' && !sessionResponse.redirected) await this.noteCredentialsRefused(sessionResponse);
          throw new Error(this.authMode === 'bearer'
            ? 'Authentication failed - token may be expired'
            : 'Invalid username or password');
        }
        const explained = await this.hooks.sessionError?.(sessionResponse);
        if (explained) throw explained;
        throw new Error(`Failed to get session: ${sessionResponse.status}`);
      }

      const session = await sessionResponse.json();
      // A session without an accounts object, an API URL and a download URL
      // is no sign-in: reading on would show an empty mailbox of account "0".
      if (
        !session || typeof session !== 'object'
        || !session.accounts || typeof session.accounts !== 'object' || Array.isArray(session.accounts)
        || typeof session.apiUrl !== 'string' || typeof session.downloadUrl !== 'string'
      ) {
        throw new Error('No mail account found in session');
      }
      this.rewriteSessionUrls(session);

      this.session = session;
      this.capabilities = session.capabilities || {};
      this.apiUrl = session.apiUrl;
      this.downloadUrl = session.downloadUrl;
      this.accounts = session.accounts || {};

      const mailAccount = session.primaryAccounts?.["urn:ietf:params:jmap:mail"];
      const fallbackAccount = Object.keys(this.accounts)[0];
      this.accountId = mailAccount || fallbackAccount;

      if (!this.accountId) {
        throw new Error('No mail account found in session');
      }

      this.startKeepAlive();
    } catch (error) {
      if (error instanceof TypeError && (
        error.message === 'Failed to fetch' ||
        error.message.includes('NetworkError') ||
        error.message === 'Load failed' ||
        error.message === 'cancelled'
      )) {
        let serverReachable = false;
        try {
          await fetch(sessionUrl, { mode: 'no-cors' });
          serverReachable = true;
        } catch { /* genuinely unreachable */ }
        if (serverReachable) {
          throw new Error('CORS_ERROR');
        }
      }
      throw error;
    }
  }

  protected startKeepAlive(): void {
    this.stopKeepAlive();

    this.pingInterval = setInterval(async () => {
      if (this.intentionallyDisconnected) return;
      // Skip ping while rate-limited to avoid compounding auth failures
      if (this.isRateLimited()) return;
      // Back off while the server is down: each consecutive failure skips
      // more ticks (30s -> 1m -> 2m -> ~5m) instead of retrying flat-out.
      if (this.pingSkipRemaining > 0) {
        this.pingSkipRemaining--;
        return;
      }
      // A push stream that delivered something within its ping interval has
      // just shown the server reachable; an echo would only repeat that. When
      // the stream goes quiet or drops, the echo is back on the next tick.
      if (this.pingFailureCount === 0 && this.isPushStreamLive()) return;
      try {
        await this.ping();
        this.pingFailureCount = 0;
        this.connectionChangeCallback?.(true);
      } catch (error) {
        if (error instanceof RateLimitError) {
          return;
        }
        // A sign-out while the ping was in flight - stay down.
        if (this.intentionallyDisconnected) return;
        this.pingFailureCount++;
        this.pingSkipRemaining = Math.min(2 ** this.pingFailureCount, 10) - 1;
        this.hooks.log?.('error', 'Keep-alive ping failed:', error);
        this.connectionChangeCallback?.(false);
        try {
          await this.reconnect();
          this.pingFailureCount = 0;
          this.pingSkipRemaining = 0;
          this.connectionChangeCallback?.(true);
        } catch (reconnectError) {
          this.hooks.log?.('error', 'Reconnection failed:', reconnectError);
        }
      }
    }, 30_000);
  }

  /** Whether the SSE stream delivered an event or a ping within the last SSE_LIVE_WINDOW. */
  protected isPushStreamLive(): boolean {
    return this.sseAbortController !== null
      && this.lastSSEActivity > 0
      && Date.now() - this.lastSSEActivity <= JmapCore.SSE_LIVE_WINDOW;
  }

  protected stopKeepAlive(): void {
    if (this.pingInterval) {
      clearInterval(this.pingInterval);
      this.pingInterval = null;
    }
  }

  async ping(): Promise<void> {
    if (!this.apiUrl) {
      throw new Error('Not connected');
    }

    const now = Date.now();
    const response = await this.request([
      ["Core/echo", { ping: "pong" }, "0"]
    ]);

    if (!resultOf(answerAt(response), "Core/echo")) {
      throw new Error('Ping failed');
    }
    this.lastPingTime = now;
  }

  async reconnect(): Promise<void> {
    if (this.intentionallyDisconnected) return;
    await this.connect();
  }

  disconnect(): void {
    this.intentionallyDisconnected = true;
    this.stopKeepAlive();
    this.stopRefusedProbe();
    this.closePushNotifications();
    if (this.rateLimitTimeout) {
      clearTimeout(this.rateLimitTimeout);
      this.rateLimitTimeout = null;
    }
    this.apiUrl = "";
    this.accountId = "";
    this.session = null;
    this.capabilities = {};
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

  /**
   * `skipOfflineRecord`: mailbox pagination records the complete list once,
   * never a capped initial response or an individual page.
   * `transfer`: a mail import or export's own request. A 429 throws
   * RateLimitError for the transfer to wait on, without pausing the rest of
   * the client, and a pause the client is in doesn't hold the transfer up.
   * `networkOnly`: only the server's own word counts. A send or a change the
   * outbox hands over must never be answered by the device: the device would
   * queue it again, or answer for the server.
   * `deviceOnly`: the other way round. What belongs to a draft saved on the
   * device stays with it, even if the server came back in between.
   */
  protected async request(methodCalls: JmapMethodCall[], using?: string[], opts?: { transfer?: boolean; skipOfflineRecord?: boolean; networkOnly?: boolean; deviceOnly?: boolean }): Promise<JmapResponse> {
    if (!this.apiUrl) {
      throw new Error('Not connected. Call connect() first.');
    }
    // Error reports keep the method names of the last calls, nothing else.
    this.hooks.recordCall?.(methodCalls.map(([name]) => name));
    // Offline mode (#523, lib/offline/): answered from this device when the
    // browser is offline or the network fails. Without offline mode no hooks
    // are set and this is the plain network request.
    const offline = this.hooks.offline?.() ?? null;
    // A stand-in id from an event or a draft created offline, still held by an
    // open dialog or a list: the server knows it by its real id, or not yet at
    // all. The store files what reached the server under the real id too.
    const standIns = offline?.resolveStandIns ? standInsIn(methodCalls) : [];
    let realIds: Record<string, string> | null = null;
    let onDeviceOnly = false;
    if (standIns.length > 0) {
      const resolved = await offline!.resolveStandIns!(this, standIns);
      const known = Object.entries(resolved).filter((entry): entry is [string, string] => !!entry[1]);
      if (known.length > 0) {
        realIds = Object.fromEntries(known);
        methodCalls = withRealIds(methodCalls, realIds);
      }
      onDeviceOnly = standIns.some((id) => !resolved[id]);
    }
    const asAsked = (response: JmapResponse) => (realIds ? withStandInsBack(response, realIds) : response);
    if (this.offlineOnly || opts?.deviceOnly || onDeviceOnly || offline?.skipNetwork(this)) {
      const local = offline && !opts?.networkOnly ? await offline.answer(this, methodCalls) : null;
      if (local) {
        this.lastAnswerFromDevice = true;
        return asAsked(local as JmapResponse);
      }
      throw new OfflineUnavailableError();
    }
    let answer: JmapResponse;
    try {
      answer = await this.networkRequest(methodCalls, using, opts);
    } catch (error) {
      // Only when the server is really gone: a refusal without CORS
      // headers looks the same to the browser and must stay an error.
      if (offline && isNetworkFailure(error) && await offline.serverGone(this, error)) {
        const local = opts?.networkOnly ? null : await offline.answer(this, methodCalls, { networkTried: true });
        if (local) {
          this.lastAnswerFromDevice = true;
          return asAsked(local as JmapResponse);
        }
      }
      throw error;
    }
    this.lastAnswerFromDevice = false;
    if (offline) {
      offline.noteNetwork(this, true);
      if (!opts?.skipOfflineRecord) offline.record(this, methodCalls, answer);
    }
    return asAsked(answer);
  }

  protected lastAnswerFromDevice = false;

  answeredFromDevice(): boolean {
    return this.lastAnswerFromDevice;
  }

  /** A request only the server may answer: for the outbox, which must see outages as outages. */
  requestNetworkOnly(methodCalls: JmapMethodCall[], using?: string[]): Promise<JmapResponse> {
    return this.request(methodCalls, using, { networkOnly: true, skipOfflineRecord: true });
  }

  protected async networkRequest(methodCalls: JmapMethodCall[], using?: string[], opts?: { transfer?: boolean }): Promise<JmapResponse> {

    const requestBody = {
      using: using || (hasSubmissionMethod(methodCalls) ? [...SUBMISSION_USING] : ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail"]),
      methodCalls,
    };
    const body = JSON.stringify(requestBody);

    const apiUrl = this.apiUrl;
    for (let attempt = 0; ; attempt++) {
      const response = await this.gated(methodCalls, () =>
        this.authenticatedFetch(apiUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body,
        }, opts?.transfer ? { transfer: true } : undefined),
      );

      const responseText = await response.text();

      if (!response.ok) {
        // Stalwart caps parallel API requests per user (maxConcurrentRequests,
        // default 4). One push event fans out into several refreshes at once
        // (folders, tag counts, thread counts, the list) - multiplied by open
        // tabs - so the ceiling is reached in ordinary use. The refusal comes
        // before any method runs, so back off briefly and replay instead of
        // failing a refresh outright (which used to blank the folder tree, #780).
        if (attempt < CONCURRENT_REQUEST_RETRY_DELAYS_MS.length && isConcurrentRequestRefusal(response.status, responseText)) {
          const base = CONCURRENT_REQUEST_RETRY_DELAYS_MS[attempt];
          await new Promise(r => setTimeout(r, base + Math.random() * base));
          continue;
        }
        this.hooks.log?.('error', 'Request failed:', response.status, responseText);
        // The status only: the answer may quote what was sent.
        if (!UNREPORTED_STATUSES.has(response.status)) this.hooks.reportFailure?.({ status: response.status });
        const failure = new Error(`Request failed: ${response.status} - ${responseText.substring(0, 200)}`);
        // A proxy in front of a server that's down: to the app, the same as no network.
        if (GATEWAY_STATUSES.has(response.status)) failure.name = 'GatewayError';
        throw failure;
      }

      let parsed: JmapResponse;
      try {
        parsed = JSON.parse(responseText);
      } catch {
        this.hooks.log?.('error', 'Failed to parse response:', responseText);
        throw new Error('Invalid JSON response from server');
      }
      if (this.hooks.reportFailure) reportMethodErrors(methodCalls, parsed, this.hooks.reportFailure);
      return parsed;
    }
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
   * it from the account's own when the user lacks the permission (#1488).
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
   * server-wide capability - accountCapabilities is a subset of it (#1239).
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
    // FileNode action fails with an authorization error (#563).
    return this.accountSupports(accountId || this.accountId, "urn:ietf:params:jmap:filenode");
  }

  getFilesAccountId(): string {
    return this.primaryAccountFor(FILENODE_CAPABILITY);
  }

  protected pollingInterval: NodeJS.Timeout | null = null;

  protected secondaryPollInterval: NodeJS.Timeout | null = null;

  protected pollingStates: { [key: string]: string } = {};

  // States already handed to the callback, which a later SSE event may skip.
  // A silent baseline prime is not in here: it can read a state before its
  // push event arrives, and that event still has to be reported.
  protected reportedStates: { [key: string]: string } = {};

  protected sseAbortController: AbortController | null = null;

  protected sseReconnectTimeout: NodeJS.Timeout | null = null;

  protected ssePingTimer: NodeJS.Timeout | null = null;

  protected lastSSEActivity: number = 0;

  // Guards a state-change poll from stacking: the 3s interval, the secondary
  // poll, and the visibility/online handlers all call checkForStateChanges, so
  // under socket pressure they would otherwise pile identical POSTs onto an
  // already-saturated pool and amplify the queueing (#781).
  protected stateCheckInFlight: Record<string, string> | null = null;

  /** Unsubscribes the page lifecycle listeners (setupBrowserEventListeners). */
  protected stopPageListeners: Array<() => void> = [];

  // Per-tab push stream budget (#702, push-budget.ts).
  static readonly MAX_SSE_STREAMS = DEFAULT_PUSH_STREAM_BUDGET.maxStreams;

  protected readonly pushBudget: PushStreamBudget;

  /** What the domain modules send their calls through (transport.ts). */
  protected readonly transport: JmapTransport;

  /** How this client takes part in the push budget: promoted to a stream when a slot frees up. */
  protected readonly pushHolder: PushStreamHolder = {
    promote: () => {
      if (!this.sseWanted || this.intentionallyDisconnected) return;
      const url = this.getEventSourceUrl();
      if (!url) return;
      // Leave the slow poll running only if it is still needed for shared
      // accounts; the SSE branch of setup re-creates it in that case.
      if (this.secondaryPollInterval) {
        clearInterval(this.secondaryPollInterval);
        this.secondaryPollInterval = null;
      }
      this.connectSSE(url);
      this.startSecondaryAccountPoll();
    },
  };

  // True between connectSSE and closePushNotifications: this client wants a
  // live stream and may be promoted into one when a slot frees up.
  protected sseWanted = false;

  /** Number of SSE streams currently held open by clients in this tab. */
  static activeSSEStreamCount(): number {
    return DEFAULT_PUSH_STREAM_BUDGET.active;
  }

  /** Whether this client holds one of the tab's SSE slots (vs. slow-polling). */
  hasSSEStream(): boolean {
    return this.pushBudget.holds(this.pushHolder);
  }

  protected static readonly STATE_TYPE_MAP: Record<string, string> = {
    'Mailbox/get': 'Mailbox',
    'Email/get': 'Email',
    'Calendar/get': 'Calendar',
    'CalendarEvent/get': 'CalendarEvent',
    'SieveScript/get': 'SieveScript',
  };

  protected static readonly POLLING_INTERVAL = 3_000;

  // Shared/secondary accounts get no SSE push (Stalwart pushes the primary
  // account only), so poll them on a slow cadence alongside SSE to keep their
  // folder + unified/All-Mail counters from going stale between focus events.
  protected static readonly SECONDARY_POLL_INTERVAL = 20_000;

  protected static readonly SSE_RECONNECT_DELAY = 3_000;

  protected static readonly SSE_PING_TIMEOUT = 90_000; // 3x the 30s ping interval

  // How long the stream's response may take. Firefox hands it over only with
  // the first data, the ping after 30s, so the 30s of an ordinary request
  // cut it off just before (#2003).
  protected static readonly SSE_CONNECT_TIMEOUT = JmapCore.SSE_PING_TIMEOUT;

  // A stream that failed to open is tried again after 3s, 6s, 12s ... up to this.
  protected static readonly SSE_RETRY_MAX_DELAY = 300_000;

  // Failed opens in a row, for the retry's backoff.
  protected sseConnectFailures = 0;

  // The 30s ping interval the stream is opened with, plus slack for a late one.
  protected static readonly SSE_LIVE_WINDOW = 45_000;

  setupPushNotifications(): boolean {
    // Nothing to listen to without the server.
    if (this.offlineOnly) return false;
    const eventSourceUrl = this.getEventSourceUrl();
    if (eventSourceUrl) {
      this.connectSSE(eventSourceUrl);
      // SSE covers the primary account only; keep shared accounts fresh too.
      this.startSecondaryAccountPoll();
    } else {
      // The fallback poll already covers every session account.
      this.startPollingFallback();
    }
    this.setupBrowserEventListeners();
    return true;
  }

  /**
   * Slow poll of the session's shared/secondary accounts, run in parallel with
   * SSE (which never reports them). Skipped when there are no shared accounts,
   * and paused while the tab is hidden (visibilitychange forces a check on
   * return). Reuses checkForStateChanges, which already reports per-account.
   */
  protected startSecondaryAccountPoll(): void {
    if (this.secondaryPollInterval) return;
    const hasSecondary = this.pollAccountIds().some((id) => id !== this.accountId);
    if (!hasSecondary) return;
    this.startSlowPoll();
  }

  /**
   * The slow (20s) state poll over every account this login can see. Used
   * alongside SSE for shared accounts, and on its own for logins that did not
   * get one of the tab's SSE slots (#702) - it covers the primary account too.
   */
  protected startSlowPoll(): void {
    if (this.secondaryPollInterval) return;
    // Prime the per-account baseline so the first tick doesn't false-fire.
    void this.fetchCurrentStates();
    this.secondaryPollInterval = setInterval(() => {
      if (this.hooks.page?.isHidden()) return;
      void this.checkForStateChanges();
    }, JmapCore.SECONDARY_POLL_INTERVAL);
  }

  protected connectSSE(templateUrl: string): void {
    this.sseWanted = true;
    if (this.isRateLimited()) {
      this.scheduleSSEReconnect();
      return;
    }

    // Budget check (#702): with no slot left in this tab, keep this login on
    // the slow poll and queue it for promotion once a holder releases. It
    // must not pin a sixth socket and starve every other request.
    if (!this.pushBudget.acquire(this.pushHolder)) {
      this.pushBudget.wait(this.pushHolder);
      this.startSlowPoll();
      return;
    }

    const url = templateUrl
      .replace('{types}', '*')
      .replace('{closeafter}', 'no')
      .replace('{ping}', '30');

    // Already-active guard (#781): never stack a second SSE stream on a live
    // one. readSSEStream only unwinds on abort or stream-end, so a previous
    // connect left open would hold its HTTP/1.1 socket indefinitely; with
    // several accounts each pinning a socket, routine JMAP POSTs then queue and
    // time out. Abort any prior stream (and its ping monitor / pending
    // reconnect) before opening the replacement. The old read loop unwinds via
    // AbortError and, because we install a fresh controller below, its
    // end-of-stream reconnect guard (`sseAbortController === controller`) no
    // longer matches, so it does not spawn a competing connection.
    if (this.sseAbortController) {
      this.sseAbortController.abort();
      this.sseAbortController = null;
    }
    this.stopSSEPingMonitor();
    if (this.sseReconnectTimeout) {
      clearTimeout(this.sseReconnectTimeout);
      this.sseReconnectTimeout = null;
    }

    // Each attempt tracks its own controller. When closePushNotifications
    // aborts a connect that is still in flight (every account switch tears
    // down and re-creates push for all connected clients), the rejection
    // lands in the catch below AFTER the next attempt has already been set
    // up - treating it as a network failure there would spawn an
    // unsupervised polling interval and, via fallbackToPolling nulling
    // sseAbortController, orphan the replacement connection.
    const controller = new AbortController();
    this.sseAbortController = controller;

    this.authenticatedFetch(url, {
      headers: { 'Accept': 'text/event-stream' },
      signal: controller.signal,
    }, { timeoutMs: JmapCore.SSE_CONNECT_TIMEOUT }).then(response => {
      if (controller.signal.aborted) return;
      if (!response.ok || !response.body) {
        this.fallbackToPolling();
        this.retrySSELater();
        return;
      }
      this.sseConnectFailures = 0;
      // The stream is back: the poll that stood in for it stops.
      if (this.pollingInterval) {
        clearInterval(this.pollingInterval);
        this.pollingInterval = null;
      }
      this.readSSEStream(response.body, controller);
      // A reopened stream does not replay missed events. Reuse the guarded,
      // bounded state poll once per successful connection, without awaiting it.
      // The first connection of a push session has no baseline yet, so this
      // only primes it; later reconnects report what changed in between.
      void this.checkForStateChanges();
    }).catch((error) => {
      // Intentional close, not a failure - no polling fallback.
      if (controller.signal.aborted) return;
      if (error instanceof RateLimitError) {
        this.sseAbortController = null;
        this.scheduleSSEReconnect();
        return;
      }
      // Poll meanwhile, and try the stream again rather than poll for good.
      this.fallbackToPolling();
      this.retrySSELater();
    });
  }

  /** Open the stream again after a failed open, with a growing delay. */
  protected retrySSELater(): void {
    if (this.intentionallyDisconnected || !this.sseWanted) return;
    const delay = Math.min(JmapCore.SSE_RECONNECT_DELAY * 2 ** this.sseConnectFailures, JmapCore.SSE_RETRY_MAX_DELAY);
    this.sseConnectFailures += 1;
    if (this.sseReconnectTimeout) clearTimeout(this.sseReconnectTimeout);
    this.sseReconnectTimeout = setTimeout(() => {
      this.sseReconnectTimeout = null;
      // Closed meanwhile, or opened again by another path (back online).
      if (this.intentionallyDisconnected || !this.sseWanted || this.sseAbortController) return;
      const url = this.getEventSourceUrl();
      if (url) this.connectSSE(url);
    }, delay);
  }

  protected async readSSEStream(body: ReadableStream<Uint8Array>, controller: AbortController): Promise<void> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    this.lastSSEActivity = Date.now();
    this.startSSEPingMonitor();

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        this.lastSSEActivity = Date.now();

        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split('\n\n');
        buffer = parts.pop() || '';

        for (const part of parts) {
          this.processSSEEvent(part);
        }
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
    }

    this.stopSSEPingMonitor();

    // Stream ended - reconnect only if this stream is still the current one
    // and was not intentionally closed. A superseded stream must not spawn a
    // second connection next to its replacement.
    if (this.sseAbortController === controller && !controller.signal.aborted) {
      this.scheduleSSEReconnect();
    }
  }

  protected processSSEEvent(raw: string): void {
    let eventType = 'message';
    let dataLines: string[] = [];

    for (const line of raw.split('\n')) {
      if (line.startsWith('event:')) {
        eventType = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trim());
      }
    }

    if (eventType === 'state' && dataLines.length > 0) {
      try {
        const change = JSON.parse(dataLines.join('\n')) as StateChange;
        const changed: Record<string, Record<string, string>> = {};
        for (const [accountId, states] of Object.entries(change.changed)) {
          for (const [type, state] of Object.entries(states)) {
            if (!state) continue;
            const key = `${accountId}:${type}`;
            if (this.reportedStates[key] === state) continue;
            (changed[accountId] ??= {})[type] = state;
            this.pollingStates[key] = state;
            this.reportedStates[key] = state;
          }
        }
        // SSE and catch-up can report the same state in either order.
        if (Object.keys(changed).length > 0) {
          const update = { ...change, changed };
          this.hooks.offline?.()?.stateChange?.(this, update);
          this.stateChangeCallback?.(update);
        }
      } catch {
        // Malformed SSE data - ignore
      }
    }
  }

  protected scheduleSSEReconnect(): void {
    if (this.intentionallyDisconnected) return;
    const eventSourceUrl = this.getEventSourceUrl();
    if (!eventSourceUrl) {
      this.fallbackToPolling();
      return;
    }
    const delay = this.isRateLimited()
      ? Math.max(this.rateLimitedUntil - Date.now(), JmapCore.SSE_RECONNECT_DELAY)
      : JmapCore.SSE_RECONNECT_DELAY;
    this.sseReconnectTimeout = setTimeout(() => {
      if (this.isRateLimited()) {
        this.scheduleSSEReconnect();
        return;
      }
      this.connectSSE(eventSourceUrl);
    }, delay);
  }

  protected fallbackToPolling(): void {
    this.sseAbortController = null;
    // No stream is held any more - hand the slot to a waiting login.
    this.pushBudget.release(this.pushHolder);
    if (!this.pollingInterval) {
      this.startPollingFallback();
    }
  }

  protected startPollingFallback(): void {
    if (this.intentionallyDisconnected) return;
    if (this.isRateLimited()) {
      return;
    }
    // Idempotent: a repeat setup (or an SSE->poll fallback that races another)
    // must not leak a second 3s interval alongside the first (#781).
    if (this.pollingInterval) return;
    this.fetchCurrentStates();
    this.pollingInterval = setInterval(() => {
      this.checkForStateChanges();
    }, JmapCore.POLLING_INTERVAL);
  }

  /**
   * Accounts whose Mailbox/Email state the poll should track. Stalwart's SSE
   * only pushes StateChange for the primary account, never for delegated/shared
   * (secondary) accounts, so their folder counters — and the unified/All-Mail
   * badges that aggregate them — would otherwise never refresh from a background
   * change. Polling every session account (primary + shared) closes that gap on
   * the visibility/interval reconcile path. Mailbox/Email get callIds are tagged
   * with the accountId (`mbx:<id>` / `eml:<id>`) so each account is compared
   * independently. (#shared-counter-push)
   */
  protected pollAccountIds(): string[] {
    const ids = Object.keys(this.accounts || {});
    return ids.length > 0 ? ids : [this.accountId];
  }

  protected buildStatePollingRequest(): { using: string[]; methodCalls: JmapMethodCall[] } {
    const using = ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:mail'];
    const methodCalls: JmapMethodCall[] = [];
    for (const acctId of this.pollAccountIds()) {
      methodCalls.push(
        ['Mailbox/get', { accountId: acctId, ids: null, properties: ['id'] }, `mbx:${acctId}`],
        ['Email/get', { accountId: acctId, ids: [], properties: ['id'] }, `eml:${acctId}`],
      );
    }

    if (this.supportsCalendars()) {
      using.push('urn:ietf:params:jmap:calendars');
      const calAccountId = this.getCalendarsAccountId();
      methodCalls.push(
        ['Calendar/get', { accountId: calAccountId, ids: null, properties: ['id'] }, 'c'],
        ['CalendarEvent/get', { accountId: calAccountId, ids: [], properties: ['id'] }, 'd'],
      );
    }

    if (this.supportsSieve()) {
      using.push('urn:ietf:params:jmap:sieve');
      methodCalls.push(
        ['SieveScript/get', { accountId: this.getSieveAccountId(), ids: [], properties: ['id'] }, 'e'],
      );
    }

    return { using, methodCalls };
  }

  /** Map a polled method response back to its (accountId, stateKey). */
  protected resolvePolledState(method: string, callId: unknown): { accountId: string; stateKey: string } | null {
    if (typeof callId === 'string') {
      if (callId.startsWith('mbx:')) return { accountId: callId.slice(4), stateKey: 'Mailbox' };
      if (callId.startsWith('eml:')) return { accountId: callId.slice(4), stateKey: 'Email' };
    }
    const stateKey = JmapCore.STATE_TYPE_MAP[method];
    return stateKey ? { accountId: this.accountId, stateKey } : null;
  }

  /**
   * Run the state-poll calls and collect their responses. The poll holds two
   * calls per account plus calendars and filters, so enough accounts (seven,
   * on Stalwart's default of 16) push it past `maxCallsInRequest`, and the
   * server refuses the whole request: change detection then stopped without
   * a sound. The calls go out in batches the server accepts, one after the
   * other to keep the socket budget (#702). A batch that fails is skipped.
   */
  protected async fetchPolledStateResponses(): Promise<JmapMethodResponse[]> {
    const { using, methodCalls } = this.buildStatePollingRequest();
    const responses: JmapMethodResponse[] = [];
    for (const group of batched(methodCalls, this.getMaxCallsInRequest())) {
      const response = await this.gated(group, () =>
        this.authenticatedFetch(this.apiUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ using, methodCalls: group }),
        }),
      );
      if (!response.ok) continue;
      const data = await response.json();
      if (Array.isArray(data?.methodResponses)) responses.push(...data.methodResponses);
    }
    return responses;
  }

  protected async fetchCurrentStates(): Promise<void> {
    if (this.isRateLimited()) {
      return;
    }
    const pollingStates = this.pollingStates;
    try {
      const responses = await this.fetchPolledStateResponses();
      if (this.pollingStates !== pollingStates) return;
      for (const [method, result, callId] of responses) {
        const resolved = this.resolvePolledState(method, callId);
        if (resolved && result?.state) {
          const key = `${resolved.accountId}:${resolved.stateKey}`;
          // Only fill gaps. Overwriting a known state, or one a live SSE event
          // set meanwhile, would swallow the change the next check reports.
          if (this.pollingStates[key] !== undefined) continue;
          this.pollingStates[key] = result.state as string;
        }
      }
    } catch {
      // Silently fail - polling will retry
    }
  }

  protected async checkForStateChanges(): Promise<void> {
    if (this.isRateLimited()) {
      return;
    }
    const pollingStates = this.pollingStates;
    // Coalesce overlapping polls within the same push lifecycle (#781).
    // A closed lifecycle's check must not block its replacement's catch-up.
    if (this.stateCheckInFlight === pollingStates) {
      return;
    }
    this.stateCheckInFlight = pollingStates;
    const previousStates = { ...pollingStates };
    try {
      // Build a per-account changed map so a background change in a shared
      // (secondary) account is reported under its own accountId — which
      // handleStateChange treats as "some mailbox changed" and refetches the
      // full (own + delegated) mailbox list from.
      const changedByAccount: Record<string, Record<string, string>> = {};

      const responses = await this.fetchPolledStateResponses();
      // Push was closed or replaced while this request was in flight.
      if (this.pollingStates !== pollingStates) return;
      for (const [method, result, callId] of responses) {
        const resolved = this.resolvePolledState(method, callId);
        const state = result?.state as string | undefined;
        if (!resolved || !state) continue;
        const key = `${resolved.accountId}:${resolved.stateKey}`;
        // An SSE event received during the poll already reported this key;
        // its state may be newer than the response, so do not overwrite it.
        if (this.pollingStates[key] !== previousStates[key]) continue;
        // No baseline yet: record it silently. Reporting it would refetch
        // everything the app has just loaded on every new push session.
        const known = this.pollingStates[key];
        if (known !== undefined && known !== state) {
          (changedByAccount[resolved.accountId] ??= {})[resolved.stateKey] = state;
          this.reportedStates[key] = state;
        }
        this.pollingStates[key] = state;
      }

      if (Object.keys(changedByAccount).length > 0) {
        this.hooks.offline?.()?.stateChange?.(this, { changed: changedByAccount });
        this.stateChangeCallback?.({ '@type': 'StateChange', changed: changedByAccount });
      }
    } catch {
      // Silently fail - polling will retry
    } finally {
      if (this.stateCheckInFlight === pollingStates) {
        this.stateCheckInFlight = null;
      }
    }
  }

  closePushNotifications(): void {
    this.sseWanted = false;
    this.pushBudget.release(this.pushHolder);
    if (this.pollingInterval) {
      clearInterval(this.pollingInterval);
      this.pollingInterval = null;
    }
    if (this.secondaryPollInterval) {
      clearInterval(this.secondaryPollInterval);
      this.secondaryPollInterval = null;
    }
    if (this.sseAbortController) {
      this.sseAbortController.abort();
      this.sseAbortController = null;
    }
    if (this.sseReconnectTimeout) {
      clearTimeout(this.sseReconnectTimeout);
      this.sseReconnectTimeout = null;
    }
    if (this.eventSource) {
      this.eventSource.close();
      this.eventSource = null;
    }
    this.stopSSEPingMonitor();
    this.cleanupBrowserEventListeners();
    this.stateChangeCallback = null;
    this.pollingStates = {};
    this.reportedStates = {};
  }

  protected startSSEPingMonitor(): void {
    this.stopSSEPingMonitor();
    this.ssePingTimer = setInterval(() => {
      if (Date.now() - this.lastSSEActivity > JmapCore.SSE_PING_TIMEOUT) {
        // SSE connection is stale - abort and reconnect
        this.stopSSEPingMonitor();
        if (this.sseAbortController) {
          this.sseAbortController.abort();
          this.sseAbortController = null;
        }
        this.scheduleSSEReconnect();
      }
    }, 30_000);
  }

  protected stopSSEPingMonitor(): void {
    if (this.ssePingTimer) {
      clearInterval(this.ssePingTimer);
      this.ssePingTimer = null;
    }
  }

  /**
   * Drop and rebuild an SSE stream that has gone quiet past the ping deadline.
   *
   * The ping monitor already does this, but it is a `setInterval`, and a
   * suspended tab - an iOS home-screen web app in particular - freezes its
   * timers along with everything else. Coming back to a page whose push
   * connection died while it slept, the monitor needs up to a full tick just to
   * notice, and the connection it is holding is one the OS already tore down.
   * Checking on the way back in makes the recovery immediate rather than
   * leaving the app on a socket that will never deliver another byte.
   */
  protected stopWatchingConnections: (() => void) | null = null;

  protected recycleStaleSSE(): void {
    if (this.intentionallyDisconnected) return;
    if (!this.sseAbortController) return;
    if (Date.now() - this.lastSSEActivity <= JmapCore.SSE_PING_TIMEOUT) return;

    this.stopSSEPingMonitor();
    this.sseAbortController.abort();
    this.sseAbortController = null;
    this.scheduleSSEReconnect();
  }

  protected setupBrowserEventListeners(): void {
    const page = this.hooks.page;
    if (page) {
      this.stopPageListeners.push(page.onVisible(() => {
        // Tab became visible - immediately check for state changes
        this.checkForStateChanges();
        this.recycleStaleSSE();
      }));
      this.stopPageListeners.push(page.onOnline(() => {
        // Network reconnected - reconnect SSE or force a poll
        const eventSourceUrl = this.getEventSourceUrl();
        if (eventSourceUrl && !this.sseAbortController) {
          this.connectSSE(eventSourceUrl);
        } else {
          this.checkForStateChanges();
        }
      }));
      // A stream under way when every connection is closed under it would stay silent.
      this.stopWatchingConnections = this.hooks.onConnectionsReset?.(() => {
        if (this.intentionallyDisconnected || !this.sseAbortController) return;
        this.stopSSEPingMonitor();
        this.sseAbortController.abort();
        this.sseAbortController = null;
        this.scheduleSSEReconnect();
      }) ?? null;
    }
  }

  protected cleanupBrowserEventListeners(): void {
    for (const stop of this.stopPageListeners.splice(0)) stop();
    this.stopWatchingConnections?.();
    this.stopWatchingConnections = null;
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

  protected setRateLimited(retryAfterMs: number): void {
    this.rateLimitedUntil = Date.now() + retryAfterMs;

    if (this.rateLimitTimeout) {
      clearTimeout(this.rateLimitTimeout);
      this.rateLimitTimeout = null;
    }

    this.rateLimitCallback?.(true, retryAfterMs);

    // Pause live updates until the server's rate-limit window expires.
    // The baseline outlives the pause, so the reconnect afterwards reports what
    // changed during the window. Fresh objects: a check still in flight from
    // before belongs to the closed session and is dropped.
    const stateChangeCallback = this.stateChangeCallback;
    const pollingStates = this.pollingStates;
    const reportedStates = this.reportedStates;
    this.closePushNotifications();
    this.stateChangeCallback = stateChangeCallback;
    this.pollingStates = { ...pollingStates };
    this.reportedStates = { ...reportedStates };

    // Schedule clearing the rate-limit flag and notifying listeners.
    this.rateLimitTimeout = setTimeout(() => {
      this.rateLimitTimeout = null;
      if (!this.isRateLimited()) {
        this.rateLimitCallback?.(false, 0);
        if (this.session && this.stateChangeCallback) {
          this.setupPushNotifications();
        }
      }
    }, retryAfterMs);
  }

  protected notifyRateLimitBlocked(retryAfterMs: number): void {
    if (!this.hooks.onRateLimitBlocked) return;

    const now = Date.now();
    if ((now - this.lastRateLimitNoticeAt) < JmapCore.RATE_LIMIT_TOAST_THROTTLE_MS) {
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

  onStateChange(callback: (change: StateChange) => void): void {
    this.stateChangeCallback = callback;
  }

  getLastStates(): AccountStates {
    return { ...this.lastStates };
  }

  setLastStates(states: AccountStates): void {
    this.lastStates = { ...states };
  }

  /** Runs one request to the server through the `gate` hook, if there is one. */
  protected gated<T>(methodCalls: JmapMethodCall[], send: () => Promise<T>): Promise<T> {
    return this.hooks.gate ? this.hooks.gate(methodCalls, send) : send();
  }

  /** `init` with the credentials mode the hooks ask for, unless it names its own. */
  protected withCredentials(init: RequestInit | undefined): RequestInit {
    if (!this.hooks.credentials || init?.credentials) return { ...init };
    return { ...init, credentials: this.hooks.credentials };
  }

  /**
   * XMLHttpRequest has no credentials mode, so in Lite on Stalwart an upload
   * with an expired access token still lets the browser act on the Basic
   * challenge and show its login dialog (#1396). When nothing has confirmed
   * the token lately (the machine slept, say), check it with a fetch first:
   * that one omits credentials, and an expired token is refreshed there.
   */
  private async confirmTokenBeforeXhr(): Promise<void> {
    // The upload doesn't go through authenticatedFetch: renew a run-out token here.
    if (this.tokenRunOut()) await this.renewExpiredToken();
    if (this.hooks.credentials !== 'omit' || this.authMode !== 'bearer' || !this.onTokenRefresh) return;
    if (Date.now() - this.authAcceptedAt < JmapCore.AUTH_ACCEPTED_FRESH_MS) return;
    await this.request([['Core/echo', {}, '0']]);
  }

  private xhrUpload(
    url: string,
    file: File,
    onProgress?: (loaded: number, total: number) => void,
    signal?: AbortSignal,
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new DOMException('Upload aborted', 'AbortError'));
        return;
      }
      const xhr = new XMLHttpRequest();
      xhr.open('POST', url, true);
      xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
      xhr.setRequestHeader('Authorization', this.authHeader);
      xhr.responseType = 'text';

      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let uploaded = 0;
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        stopWatchingConnections?.();
        xhr.onload = xhr.onerror = xhr.onabort = xhr.ontimeout = null;
        xhr.upload.onprogress = null;
      };
      const settle = (complete: () => void): boolean => {
        if (settled) return false;
        settled = true;
        cleanup();
        complete();
        return true;
      };
      const abortWith = (error: Error) => {
        // Settle first: abort() may synchronously dispatch an abort event.
        if (settle(() => reject(error))) xhr.abort();
      };
      const onAbort = () => abortWith(new DOMException('Upload aborted', 'AbortError'));
      const onTimeout = () => abortWith(new RequestTimeoutError(JmapCore.TRANSFER_TIMEOUT_MS));
      const stopWatchingConnections = this.hooks.onConnectionsReset?.(onTimeout);
      const resetWatchdog = () => {
        clearTimeout(timer);
        // XHR uses this budget for inactivity, unlike fetch's deadline until
        // response headers. Additional upload bytes renew it; after 100% it
        // stays armed while waiting for the terminal response.
        timer = setTimeout(onTimeout, JmapCore.TRANSFER_TIMEOUT_MS);
      };

      xhr.upload.onprogress = (ev) => {
        if (settled) return;
        if (ev.loaded > uploaded) {
          uploaded = ev.loaded;
          resetWatchdog();
        }
        // ev.total is only meaningful when lengthComputable; fall back
        // to file.size so callers always get a usable denominator.
        onProgress?.(ev.loaded, ev.lengthComputable ? ev.total : file.size);
      };
      xhr.onload = () => settle(() => {
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(xhr.responseText);
        } else {
          // Retry-After only counts for 429: too many uploads.
          reject(uploadRefusedError(xhr.status, xhr.responseText, xhr.status === 429 ? xhr.getResponseHeader('Retry-After') : null));
        }
      });
      xhr.onerror = () => settle(() => reject(new Error('Upload network error')));
      xhr.onabort = () => settle(() => reject(new DOMException('Upload aborted', 'AbortError')));
      xhr.ontimeout = onTimeout;

      try {
        signal?.addEventListener('abort', onAbort, { once: true });
        // Fire 0% immediately so the UI leaves its initial state even
        // before the first network packet flushes.
        onProgress?.(0, file.size);
        if (settled) return;
        resetWatchdog();
        xhr.send(file);
      } catch (error) {
        settle(() => reject(error));
      }
    });
  }

  // Signature accepts either the legacy positional accountId string OR
  // the options bag introduced for progress / signal so existing
  // call-sites keep compiling without touching every plugin.
  async uploadBlob(
    file: File,
    optsOrAccountId?:
      | string
      | {
          accountId?: string;
          onProgress?: (loaded: number, total: number) => void;
          signal?: AbortSignal;
          /** A file already held on this device that's on its way up: an outage is an error, not a second copy. */
          noHold?: boolean;
        },
  ): Promise<{ blobId: string; size: number; type: string }> {
    const opts =
      typeof optsOrAccountId === 'string'
        ? { accountId: optsOrAccountId }
        : optsOrAccountId ?? {};
    if (!this.session) {
      throw new Error('Not connected. Call connect() first.');
    }

    const uploadUrl = this.session.uploadUrl;
    if (!uploadUrl) {
      throw new Error('Upload URL not available');
    }

    const targetAccountId = opts.accountId || this.accountId;
    const finalUploadUrl = uploadUrl.replace('{accountId}', encodeURIComponent(targetAccountId));

    // Offline (#523): the file stays on this device under a stand-in id and
    // is uploaded when the message it belongs to is sent from the outbox.
    const offline = this.hooks.offline?.() ?? null;
    if (this.offlineOnly || offline?.skipNetwork(this)) {
      const held = offline && !opts.noHold ? await offline.holdUpload(this, file, targetAccountId) : null;
      if (held) return held;
      throw new OfflineUnavailableError();
    }

    // XHR path: fetch() does not expose upload progress events, so when the
    // caller wants progress (or an AbortSignal) we use XMLHttpRequest. The
    // fetch path is kept for callers that don't need either, to preserve
    // existing 401/retry behaviour through authenticatedFetch().
    let responseText: string;
    try {
      if (opts.onProgress || opts.signal) {
        await this.confirmTokenBeforeXhr();
        responseText = await this.xhrUpload(
          finalUploadUrl,
          file,
          opts.onProgress,
          opts.signal,
        );
      } else {
        const response = await this.authenticatedFetch(finalUploadUrl, {
          method: 'POST',
          headers: { 'Content-Type': file.type || 'application/octet-stream' },
          body: file,
        }, { timeoutMs: JmapCore.TRANSFER_TIMEOUT_MS }).catch((error: unknown) => {
          // The server answered this upload with 429: too many uploads.
          if (error instanceof RateLimitError && error.retryAfterHeader !== undefined) {
            markUploadRefused(error, 429, error.retryAfterHeader);
          }
          throw error;
        });
        if (!response.ok) {
          const errorText = await response.text();
          throw uploadRefusedError(response.status, errorText, response.headers.get('Retry-After'));
        }
        responseText = await response.text();
      }
    } catch (error) {
      // The server is gone though the browser says it's online (#523): the
      // file waits on this device as when offline. Asking whether it is
      // gone tells an outage from a refusal (a too-large file, a quota).
      if (offline && !opts.noHold && !opts.signal?.aborted && await offline.serverGone(this)) {
        const held = await offline.holdUpload(this, file, targetAccountId);
        if (held) return held;
      }
      throw error;
    }
    let result;
    try {
      result = JSON.parse(responseText);
    } catch {
      throw new Error('Invalid JSON response from upload');
    }

    // Direct format: { blobId, type, size }
    if (result.blobId) {
      return {
        blobId: result.blobId,
        size: result.size || file.size,
        type: result.type || file.type,
      };
    }

    // Nested format: { [accountId]: { blobId, type, size } }
    const blobInfo = result[targetAccountId];
    if (blobInfo?.blobId) {
      return {
        blobId: blobInfo.blobId,
        size: blobInfo.size || file.size,
        type: blobInfo.type || file.type,
      };
    }

    throw new Error('Invalid upload response: blobId not found');
  }

  async fetchBlob(blobId: string, name?: string, type?: string, accountId?: string): Promise<Blob> {
    const url = this.getBlobDownloadUrl(blobId, name, type, accountId);
    const response = await this.offlineAwareDownload(url, blobId, accountId);
    if (response instanceof Blob) return response;
    if (!response.ok) {
      throw new Error(`Failed to fetch blob: ${response.status}`);
    }
    const downloaded = await response.blob();
    const blob = this.hooks.blobType?.(downloaded, this.serverUrl, type) ?? downloaded;
    this.hooks.offline?.()?.recordBlob(this, blobId, accountId || this.accountId, blob);
    return blob;
  }

  /**
   * A blob download, or the copy kept on this device (#523) when the
   * browser is offline or the network fails.
   */
  private async offlineAwareDownload(url: string, blobId: string, accountId: string | undefined): Promise<Response | Blob> {
    const offline = this.hooks.offline?.() ?? null;
    const account = accountId || this.accountId;
    // A file attached offline only exists on this device, whatever the network does.
    if (this.offlineOnly || this.hooks.isDeviceBlob?.(blobId) || offline?.skipNetwork(this)) {
      const local = offline ? await offline.blob(this, blobId, account) : null;
      if (local) return local;
      throw new OfflineUnavailableError();
    }
    try {
      return await this.authenticatedFetch(url, {}, { timeoutMs: JmapCore.TRANSFER_TIMEOUT_MS });
    } catch (error) {
      if (offline && isNetworkFailure(error) && await offline.serverGone(this)) {
        const local = await offline.blob(this, blobId, account);
        if (local) return local;
      }
      throw error;
    }
  }

  /**
   * One blob for the mail export, outside the client-wide rate limit: a 429
   * throws RateLimitError for the export to wait on instead of pausing every
   * other request (authenticatedFetch would). A 401 goes through fetchBlob,
   * which renews the session or token.
   */
  async fetchBlobForTransfer(blobId: string, accountId: string | undefined, signal?: AbortSignal): Promise<Uint8Array> {
    const url = this.getBlobDownloadUrl(blobId, 'message.eml', 'message/rfc822', accountId);
    const response = await this.timedFetch(url, { signal }, { Authorization: this.authHeader }, JmapCore.TRANSFER_TIMEOUT_MS);
    if (response.status === 401) {
      return new Uint8Array(await (await this.fetchBlob(blobId, 'message.eml', 'message/rfc822', accountId)).arrayBuffer());
    }
    if (response.status === 429) throw new RateLimitError(JmapCore.parseRetryAfter(response));
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw new Error(`Failed to fetch blob: ${response.status} - ${body}`);
    }
    return new Uint8Array(await response.arrayBuffer());
  }

  /**
   * The contents of many blobs as base64, through Blob/get (RFC 9404), for an
   * export that needs a lot of them: one download per blob queues behind the
   * server's per-user limits (Stalwart: 4 requests at a time, 1000 a minute),
   * while one Blob/get returns many.
   *
   * More blobs than two of the largest photos would fill are first asked for
   * their sizes, then fetched in requests of about BLOB_BATCH_BYTES, so a
   * response stays bounded however large the photos are.
   *
   * Null when the session doesn't advertise the blob capability, which then
   * must stay out of `using`. Blobs the server doesn't find are left out; once
   * a request fails, the blobs not fetched yet are listed in `failed`.
   *
   * Stalwart answers Blob/get only in accounts the user is a member of: an
   * address book shared with the user is in an account that isn't one, and
   * the call comes back `forbidden` ("You are not an owner of account ...").
   * It checks the access to each blob by itself, though, whichever account the
   * request names, so the rest are asked for in the user's own account.
   */
  async getBlobsAsBase64(blobIds: string[], accountId?: string, options?: { sized?: boolean }): Promise<BlobBatch | null> {
    if (!this.hasCapability(BLOB_CAPABILITY)) return null;
    let account = accountId || this.accountId;
    const ids = [...new Set(blobIds)];
    const data = new Map<string, string>();
    const blobGet = async (chunk: string[], property: "size" | "data:asBase64") => {
      const call = () => this.request([
        ["Blob/get", { accountId: account, ids: chunk, properties: [property] }, "0"],
      ], ["urn:ietf:params:jmap:core", BLOB_CAPABILITY], { transfer: options?.sized });
      let answer = answerAt(await call());
      if (methodErrorOf(answer)?.type === "forbidden" && account !== this.accountId) {
        account = this.accountId;
        answer = answerAt(await call());
      }
      const result = resultOf(answer, "Blob/get");
      if (!result) {
        const error = answer?.[1];
        throw jmapError(`Blob/get failed: ${error?.description || error?.type || "unknown"}`, error);
      }
      return (result.list ?? []) as Array<Record<string, unknown>>;
    };

    let chunks: string[][] = ids.length > 0 ? [ids] : [];
    // `sized`: the caller already kept the batch within BLOB_BATCH_BYTES (the mail export knows each message's size).
    if (!options?.sized && ids.length * BLOB_LARGE_BYTES > BLOB_BATCH_BYTES) {
      const sizes = new Map<string, number | undefined>();
      try {
        for (const chunk of batched(ids, this.getMaxObjectsInGet())) {
          for (const blob of await blobGet(chunk, "size")) {
            if (typeof blob.id === "string") sizes.set(blob.id, typeof blob.size === "number" ? blob.size : undefined);
          }
        }
      } catch (error) {
        this.hooks.log?.('debug', "Blob/get of sizes failed:", error);
        return { data, failed: ids };
      }
      chunks = batchedBySize(ids.filter((id) => sizes.has(id)), (id) => sizes.get(id), BLOB_BATCH_BYTES, this.getMaxObjectsInGet());
    }

    for (let i = 0; i < chunks.length; i++) {
      try {
        for (const blob of await blobGet(chunks[i], "data:asBase64")) {
          const base64 = blob["data:asBase64"];
          if (typeof blob.id === "string" && typeof base64 === "string") data.set(blob.id, base64);
        }
      } catch (error) {
        this.hooks.log?.('debug', "Blob/get failed:", error);
        return { data, failed: chunks.slice(i).flat() };
      }
    }
    return { data, failed: [] };
  }

  // ── S/MIME raw-email helpers ─────────────────────────────────────

  /** Fetch blob content as an ArrayBuffer (for S/MIME byte processing). */
  async fetchBlobArrayBuffer(blobId: string, name?: string, type?: string, accountId?: string, rangeHeader?: number): Promise<ArrayBuffer> {
    const url = this.getBlobDownloadUrl(blobId, name, type, accountId);
    const response = await this.offlineAwareDownload(url, blobId, accountId);
    if (response instanceof Blob) {
      const bytes = await response.arrayBuffer();
      return rangeHeader ? bytes.slice(0, rangeHeader) : bytes;
    }
    if (!response.ok) {
      throw new Error(`Failed to fetch blob: ${response.status}`);
    }

    const maxBytes = rangeHeader;

    // If no Range header requested or stream is missing, fallback to standard arrayBuffer()
    if (!maxBytes || !response.body) {
      return response.arrayBuffer();
    }
    // used to download only the first N bytes of a blob, e.g. for S/MIME /PGP encryption verification
    // Currently, Stalwart server does not support Range requests for the download endpoint, 
    // so we have to read the stream and cancel it after reading the first N bytes.
    // Stream reading with early termination via reader.cancel()
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let bytesRead = 0;

    try {
      while (bytesRead < maxBytes) {
        const { done, value } = await reader.read();
        if (done) break;

        chunks.push(value);
        bytesRead += value.length;
      }
    } finally {
      // Cancel the response body stream to close the network connection early
      await reader.cancel().catch(() => {});
    }

    // Slice exact requested length and copy chunks into a contiguous ArrayBuffer
    const totalLength = Math.min(bytesRead, maxBytes);
    const result = new Uint8Array(totalLength);
    let offset = 0;

    // Iterate over each chunk of binary data (Uint8Array) collected during the stream
    for (const chunk of chunks) {
      // Determine how many bytes to copy from the current chunk without exceeding totalLength
      const bytesToCopy = Math.min(chunk.length, totalLength - offset);
      // Copy the needed slice from the chunk into the target array starting at the current offset
      result.set(chunk.subarray(0, bytesToCopy), offset);
      // Move the offset forward by the number of bytes just written
      offset += bytesToCopy;
      // Stop processing further chunks if the target size limit has been reached
      if (offset >= totalLength) break;
    }

    return result.buffer;
  }
}
