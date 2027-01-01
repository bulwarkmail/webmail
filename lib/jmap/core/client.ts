/**
 * The JMAP client core (RFC 8620): the session, authentication, requests
 * with their limits and retries, refusals and rate limits, capabilities, and
 * push (EventSource, or polling where there is none).
 *
 * It knows nothing about the app around it. What it needs from there comes
 * in as hooks (JmapCoreHooks): how to reach the server from a desktop shell,
 * error reporting, offline answers, and a gate in front of requests.
 */
import { call, sendBatch } from './batch';
import { BlobTransfers } from './blobs';
import type { JmapTransport, RequestOptions } from './transport';
import { answerAt, resultOf } from './calls';
import { CredentialsRefusedError, LoginTurnedAwayError, RateLimitError } from './errors';
import { isNetworkFailure, OfflineUnavailableError } from './interceptor';
import { askerOf, markAnswer } from './origin';
import { CONCURRENT_REQUEST_RETRY_DELAYS_MS, isConcurrentRequestRefusal } from './server-quirks';
import { isUnsupportedStalwart, STALWART_TOO_OLD } from './server-floor';
import { PushConnection } from './push';
import type { JmapCoreHooks } from './session';
import {
  CORE_CAPABILITY, MAIL_CAPABILITY, SUBMISSION_CAPABILITY,
  type JmapMethodCall, type JmapResponse,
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

export class JmapCore extends PushConnection {
  /** Pass this to the typed calls after connecting, e.g. mail.getEmailObjects. */
  readonly transport: JmapTransport;

  /** The same for work nobody waits on (counts, owners, quota): it goes after what someone waits for. */
  protected readonly backgroundTransport: JmapTransport;

  protected pingInterval: ReturnType<typeof setInterval> | null = null;

  // Consecutive keep-alive failures; failed pings skip upcoming ticks
  // (30s -> 1m -> 2m -> ~5m) instead of hammering a down server.
  protected pingFailureCount = 0;

  protected pingSkipRemaining = 0;

  // An echo still on its way: a tick skips instead of queueing another.
  protected pinging = false;

  constructor(serverUrl: string, username: string, password: string, hooks: JmapCoreHooks = {}) {
    super(serverUrl, username, password, hooks);
    this.transport = {
      // Only the arguments the caller gave, as a direct call would pass them.
      request: (...args) => this.request(...args),
      upload: (accountId, body, contentType) => {
        const template = this.session?.uploadUrl;
        if (!template) throw new Error('Upload URL not available');
        const url = template.replace('{accountId}', encodeURIComponent(accountId));
        return this.inSlot((timeoutMs) => this.authenticatedFetch(url, {
          method: 'POST',
          headers: { 'Content-Type': contentType },
          body,
        }, { timeoutMs }), JmapCore.REQUEST_TIMEOUT_MS, { kind: 'upload' });
      },
      download: (accountId, blobId, name, type, options) => {
        const url = this.getBlobDownloadUrl(blobId, name, type, accountId);
        return this.inSlot(
          (timeoutMs) => this.authenticatedFetch(url, {}, { timeoutMs }),
          JmapCore.REQUEST_TIMEOUT_MS,
          { kind: options?.background ? 'background' : 'download' },
        );
      },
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
    this.backgroundTransport = {
      ...this.transport,
      request: (methodCalls, using, options) => this.request(methodCalls, using, { ...options, background: true }),
      download: (accountId, blobId, name, type, options) => this.transport.download(accountId, blobId, name, type, { ...options, background: true }),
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
      get quirks() { return client.quirks; },
      confirmTokenBeforeXhr: (options) => this.confirmTokenBeforeXhr(options),
      timedFetch: (...args) => this.timedFetch(...args),
      authenticatedFetch: (...args) => this.authenticatedFetch(...args),
      parseRetryAfter: JmapCore.parseRetryAfter,
      inBlobSlot: (kind, send, timeoutMs, signal) => this.inSlot(send, timeoutMs, { kind, signal }),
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
    const header = this.authHeader;

    try {
      const sessionResponse = await this.fetchSessionResponse();

      if (!sessionResponse.ok) {
        if (sessionResponse.status === 401) {
          // A token's refusal was counted on the way here, if it counts at all.
          await this.noteSessionRefused(sessionResponse, header);
          throw new Error(this.authMode === 'bearer'
            ? 'Authentication failed - token may be expired'
            : 'Invalid username or password');
        }
        const explained = await this.hooks.sessionError?.(sessionResponse);
        if (explained) throw explained;
        const failed = `Failed to get session: ${sessionResponse.status}`;
        throw this.accessRefused ? new LoginTurnedAwayError(failed) : new Error(failed);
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
      if (isUnsupportedStalwart(session)) throw new Error(STALWART_TOO_OLD);
      this.rewriteSessionUrls(session);

      this.session = session;
      this.capabilities = session.capabilities || {};
      this.requestSlots.limitChanged();
      this.apiUrl = session.apiUrl;
      this.downloadUrl = session.downloadUrl;
      this.accounts = session.accounts;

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
          throw new Error('CORS_ERROR', { cause: error });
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
      if (this.pinging) return;
      this.pinging = true;
      try {
        // Background, but with a deadline that counts its wait for a slot, as
        // when it was a user request: a lost connection shows within 30 s of
        // the tick either way.
        await this.ping({ background: true, deadlineCountsWait: true });
        this.pingFailureCount = 0;
        this.connectionChangeCallback?.(true);
      } catch (error) {
        if (error instanceof RateLimitError) {
          return;
        }
        // A sign-out or a refused password while the ping was in flight - stay down.
        if (this.intentionallyDisconnected || this.isPasswordRefused()) return;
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
      } finally {
        this.pinging = false;
      }
    }, 30_000);
  }

  protected stopKeepAlive(): void {
    if (this.pingInterval) {
      clearInterval(this.pingInterval);
      this.pingInterval = null;
    }
  }

  /** `background`: the keep-alive's own echo, which nobody waits for. */
  async ping(options?: { background?: boolean; deadlineCountsWait?: boolean }): Promise<void> {
    if (!this.apiUrl) {
      throw new Error('Not connected');
    }

    const response = await sendBatch(this.transport, [
      call("Core/echo", { ping: "pong" })
    ], undefined, options?.background ? { background: true, deadlineCountsWait: options.deadlineCountsWait } : undefined);

    if (!resultOf(answerAt(response), "Core/echo")) {
      throw new Error('Ping failed');
    }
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
  protected async request(methodCalls: JmapMethodCall[], using?: string[], opts?: RequestOptions): Promise<JmapResponse> {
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
    const asked = methodCalls;
    const asker = askerOf(this);
    methodCalls = plan.calls;
    const asAsked = (response: JmapResponse) => markAnswer(asker, asked, plan.restore ? plan.restore(response) : response);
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
    if (Array.isArray(answer?.methodResponses)) {
      this.recordStatesFromResponses(answer.methodResponses);
    }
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

  protected async networkRequest(methodCalls: JmapMethodCall[], using?: string[], opts?: RequestOptions): Promise<JmapResponse> {

    const requestBody = {
      using: using || (hasSubmissionMethod(methodCalls) ? [...SUBMISSION_USING] : ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail"]),
      methodCalls,
    };
    const body = JSON.stringify(requestBody);

    const apiUrl = this.apiUrl;
    for (let attempt = 0; ; attempt++) {
      // A mail import or export's own requests are bulk work, as background work is.
      const kind = opts?.background || opts?.transfer ? 'background' : 'user';
      const response = await this.gated(methodCalls, (timeoutMs) =>
        this.authenticatedFetch(apiUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body,
          ...(opts?.signal ? { signal: opts.signal } : {}),
        }, { timeoutMs, ...(opts?.transfer ? { transfer: true } : {}) }),
      { kind, signal: opts?.signal, deadlineCountsWait: opts?.deadlineCountsWait });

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
        const failure = new Error(`Request failed: ${response.status} - ${responseText.substring(0, 200)}`) as Error & { httpStatus?: number };
        failure.httpStatus = response.status;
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

  /**
   * XMLHttpRequest has no credentials mode, so in Lite on Stalwart an upload
   * with an expired access token still lets the browser act on the Basic
   * challenge and show its login dialog. When nothing has confirmed
   * the token lately (the machine slept, say), check it with a fetch first:
   * that one omits credentials, and an expired token is refreshed there.
   */
  private async confirmTokenBeforeXhr(options?: { renewOnly?: boolean }): Promise<void> {
    // The upload doesn't go through authenticatedFetch: a refused password
    // stops it here, and a run-out token is renewed.
    if (this.passwordCheck) await this.passwordCheck;
    if (this.isPasswordRefused()) throw new CredentialsRefusedError();
    if (this.tokenRunOut()) await this.renewExpiredToken();
    if (options?.renewOnly) return;
    if (this.hooks.credentials !== 'omit' || this.authMode !== 'bearer' || !this.onTokenRefresh) return;
    if (Date.now() - this.authAcceptedAt < JmapCore.AUTH_ACCEPTED_FRESH_MS) return;
    await sendBatch(this.transport, [call('Core/echo', {})]);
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
