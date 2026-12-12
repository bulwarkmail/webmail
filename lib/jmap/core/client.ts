/**
 * The JMAP client core (RFC 8620): the session, authentication, requests
 * with their limits and retries, refusals and rate limits, capabilities, and
 * push (EventSource, or polling where there is none).
 *
 * It knows nothing about the app around it. What it needs from there comes
 * in as hooks (JmapCoreHooks): how to reach the server from a desktop shell,
 * error reporting, offline answers, and a gate in front of requests.
 */
import { batched } from './request-limits';
import { BlobTransfers } from './blobs';
import type { JmapTransport } from './transport';
import { DEFAULT_PUSH_STREAM_BUDGET, type PushStreamBudget, type PushStreamHolder } from './push-budget';
import { answerAt, resultOf } from './calls';
import { RateLimitError } from './errors';
import { isNetworkFailure, OfflineUnavailableError } from './interceptor';
import { CONCURRENT_REQUEST_RETRY_DELAYS_MS, isConcurrentRequestRefusal } from './server-quirks';
import { SessionConnection, type JmapCoreHooks } from './session';
import {
  CORE_CAPABILITY, MAIL_CAPABILITY, SUBMISSION_CAPABILITY,
  type AccountStates, type JmapMethodCall, type JmapMethodResponse, type JmapResponse, type StateChange,
} from './protocol';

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

const SUBMISSION_USING = [CORE_CAPABILITY, MAIL_CAPABILITY, SUBMISSION_CAPABILITY] as const;

function hasSubmissionMethod(methodCalls: JmapMethodCall[]): boolean {
  return methodCalls.some(([method]) => method.startsWith('Identity/') || method.startsWith('EmailSubmission/'));
}

const GATEWAY_STATUSES = new Set([502, 503, 504]);

export class JmapCore extends SessionConnection {
  protected lastPingTime: number = 0;

  protected pingInterval: NodeJS.Timeout | null = null;

  // Consecutive keep-alive failures; failed pings skip upcoming ticks
  // (30s -> 1m -> 2m -> ~5m) instead of hammering a down server.
  protected pingFailureCount = 0;

  protected pingSkipRemaining = 0;

  protected eventSource: EventSource | null = null;

  protected stateChangeCallback: ((change: StateChange) => void) | null = null;

  protected lastStates: AccountStates = {};

  constructor(serverUrl: string, username: string, password: string, hooks: JmapCoreHooks = {}) {
    super(serverUrl, username, password, hooks);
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
    this.blobs = this.blobTransfers();
  }

  private readonly blobs: BlobTransfers;

  private blobTransfers(): BlobTransfers {
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- read the live session after reconnect
    const client = this;
    return new BlobTransfers({
      client,
      hooks: this.hooks,
      transport: this.transport,
      get session() { return client.session; },
      get downloadUrl() { return client.downloadUrl; },
      confirmTokenBeforeXhr: () => this.confirmTokenBeforeXhr(),
      timedFetch: (...args) => this.timedFetch(...args),
      authenticatedFetch: (...args) => this.authenticatedFetch(...args),
      parseRetryAfter: JmapCore.parseRetryAfter,
    });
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
    // The interceptor (JmapCoreHooks.interceptor) may rewrite the calls,
    // answer without the network, and keep what the server answered.
    // Without one this is the plain network request.
    const interceptor = this.hooks.interceptor?.() ?? null;
    const prepared = interceptor?.prepare?.(this, methodCalls) ?? { calls: methodCalls };
    const plan = prepared instanceof Promise ? await prepared : prepared;
    methodCalls = plan.calls;
    const asAsked = (response: JmapResponse) => (plan.restore ? plan.restore(response) : response);
    if (this.offlineOnly || opts?.deviceOnly || plan.localOnly || interceptor?.bypassNetwork(this)) {
      const local = interceptor && !opts?.networkOnly ? await interceptor.answer(this, methodCalls, { networkFailed: false }) : null;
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
      // A plain answer costs no turn before the error goes on.
      const gone = interceptor && isNetworkFailure(error) ? interceptor.unreachable(this, error) : false;
      if (interceptor && (gone instanceof Promise ? await gone : gone)) {
        const local = opts?.networkOnly ? null : await interceptor.answer(this, methodCalls, { networkFailed: true });
        if (local) {
          this.lastAnswerFromDevice = true;
          return asAsked(local as JmapResponse);
        }
      }
      throw error;
    }
    this.lastAnswerFromDevice = false;
    interceptor?.answered(this, methodCalls, answer, { keep: !opts?.skipOfflineRecord });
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
        // failing a refresh outright (which used to blank the folder tree).
        if (this.quirks.replayConcurrencyRefusals && attempt < CONCURRENT_REQUEST_RETRY_DELAYS_MS.length && isConcurrentRequestRefusal(response.status, responseText)) {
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
  // already-saturated pool and amplify the queueing.
  protected stateCheckInFlight: Record<string, string> | null = null;

  /** Unsubscribes the page lifecycle listeners (setupBrowserEventListeners). */
  protected stopPageListeners: Array<() => void> = [];

  // Per-tab push stream budget (push-budget.ts).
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
  // cut it off just before.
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
   * get one of the tab's SSE slots - it covers the primary account too.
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

    // Budget check: with no slot left in this tab, keep this login on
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

    // Already-active guard: never stack a second SSE stream on a live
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
          this.hooks.interceptor?.()?.stateChange?.(this, update);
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
    // must not leak a second 3s interval alongside the first.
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
   * other to keep the socket budget. A batch that fails is skipped.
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
    // Coalesce overlapping polls within the same push lifecycle.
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
        this.hooks.interceptor?.()?.stateChange?.(this, { changed: changedByAccount });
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

  onStateChange(callback: (change: StateChange) => void): void {
    this.stateChangeCallback = callback;
  }

  getLastStates(): AccountStates {
    return { ...this.lastStates };
  }

  setLastStates(states: AccountStates): void {
    this.lastStates = { ...states };
  }

  /**
   * XMLHttpRequest has no credentials mode, so in Lite on Stalwart an upload
   * with an expired access token still lets the browser act on the Basic
   * challenge and show its login dialog. When nothing has confirmed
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

  getBlobDownloadUrl(...args: Parameters<BlobTransfers['getBlobDownloadUrl']>) {
    return this.blobs.getBlobDownloadUrl(...args);
  }

  uploadBlob(...args: Parameters<BlobTransfers['uploadBlob']>) {
    return this.blobs.uploadBlob(...args);
  }

  fetchBlob(...args: Parameters<BlobTransfers['fetchBlob']>) {
    return this.blobs.fetchBlob(...args);
  }

  fetchBlobForTransfer(...args: Parameters<BlobTransfers['fetchBlobForTransfer']>) {
    return this.blobs.fetchBlobForTransfer(...args);
  }

  getBlobsAsBase64(...args: Parameters<BlobTransfers['getBlobsAsBase64']>) {
    return this.blobs.getBlobsAsBase64(...args);
  }

  fetchBlobArrayBuffer(...args: Parameters<BlobTransfers['fetchBlobArrayBuffer']>) {
    return this.blobs.fetchBlobArrayBuffer(...args);
  }
}
