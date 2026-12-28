/** Live state updates for a session, by push stream or polling. */
import { call, type Call } from './batch';
import { batched } from './request-limits';
import { DEFAULT_PUSH_STREAM_BUDGET, type PushStreamHolder } from './push-budget';
import { RateLimitError } from './errors';
import { SessionConnection } from './session';
import type { JmapMethodResponse, StateChange } from './protocol';

export abstract class PushConnection extends SessionConnection {
  protected stateChangeCallback: ((change: StateChange) => void) | null = null;

  /** Whether the SSE stream delivered an event or a ping within the last SSE_LIVE_WINDOW. */
  public isPushStreamLive(): boolean {
    return this.sseAbortController !== null
      && this.lastSSEActivity > 0
      && Date.now() - this.lastSSEActivity <= PushConnection.SSE_LIVE_WINDOW;
  }

  protected pollingInterval: ReturnType<typeof setTimeout> | null = null;

  protected secondaryPollInterval: ReturnType<typeof setTimeout> | null = null;

  protected pollingStates: { [key: string]: string } = {};

  // States already handed to the callback, which a later SSE event may skip.
  // A silent baseline prime is not in here: it can read a state before its
  // push event arrives, and that event still has to be reported.
  protected reportedStates: { [key: string]: string } = {};

  protected sseAbortController: AbortController | null = null;

  protected sseReconnectTimeout: ReturnType<typeof setTimeout> | null = null;

  protected ssePingTimer: ReturnType<typeof setTimeout> | null = null;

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

  protected readonly pushBudget = this.hooks.pushBudget ?? DEFAULT_PUSH_STREAM_BUDGET;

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

  /** Whether this client holds one of the tab's SSE slots (vs. slow-polling). */
  hasSSEStream(): boolean {
    return this.pushBudget.holds(this.pushHolder);
  }

  /** Last known collection state token (from SSE push, state poll, or passive response tracking). */
  public getKnownState(type: string, accountId?: string): string | undefined {
    const target = accountId || this.accountId;
    return target ? this.pollingStates[`${target}:${type}`] : undefined;
  }

  protected static readonly STATE_TYPE_MAP: Record<string, string> = {
    'Mailbox/get': 'Mailbox',
    'Email/get': 'Email',
    'Calendar/get': 'Calendar',
    'CalendarEvent/get': 'CalendarEvent',
    'SieveScript/get': 'SieveScript',
  };

  protected static readonly PASSIVE_STATE_TYPE_MAP: Record<string, string> = {
    'Mailbox/get': 'Mailbox',
    'Mailbox/set': 'Mailbox',
    'Mailbox/changes': 'Mailbox',
    'Email/get': 'Email',
    'Email/set': 'Email',
    'Email/changes': 'Email',
    'Thread/get': 'Thread',
    'Thread/changes': 'Thread',
    'Calendar/get': 'Calendar',
    'Calendar/set': 'Calendar',
    'Calendar/changes': 'Calendar',
    'CalendarEvent/get': 'CalendarEvent',
    'CalendarEvent/set': 'CalendarEvent',
    'CalendarEvent/changes': 'CalendarEvent',
    'SieveScript/get': 'SieveScript',
    'SieveScript/set': 'SieveScript',
    'EmailSubmission/get': 'EmailSubmission',
    'EmailSubmission/set': 'EmailSubmission',
    'EmailSubmission/changes': 'EmailSubmission',
  };

  /** True once connectSSE has established at least one stream in this push session. */
  protected sseHasConnected = false;

  /**
   * Passively captures collection state tokens returned by ordinary JMAP
   * requests so initial SSE connect can skip a duplicate state-poll round trip
   * and cached views can check whether Email state moved on SSE.
   */
  protected recordStatesFromResponses(methodResponses: JmapMethodResponse[]): void {
    for (const [method, result] of methodResponses) {
      const stateKey = PushConnection.PASSIVE_STATE_TYPE_MAP[method];
      if (!stateKey || !result || typeof result !== 'object') continue;
      const r = result as { accountId?: unknown; state?: unknown; newState?: unknown };
      const state = typeof r.newState === 'string' && r.newState
        ? r.newState
        : typeof r.state === 'string' && r.state
          ? r.state
          : undefined;
      if (!state) continue;
      const accountId = typeof r.accountId === 'string' && r.accountId ? r.accountId : this.accountId;
      if (accountId) this.pollingStates[`${accountId}:${stateKey}`] = state;
      // The poll keeps the scripts' state under the mail account, wherever they are (resolvePolledState).
      if (this.accountId && stateKey === 'SieveScript' && accountId === this.getSieveAccountId()) {
        this.pollingStates[`${this.accountId}:${stateKey}`] = state;
      }
    }
  }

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
  protected static readonly SSE_CONNECT_TIMEOUT = PushConnection.SSE_PING_TIMEOUT;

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
    }, PushConnection.SECONDARY_POLL_INTERVAL);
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
    }, { timeoutMs: PushConnection.SSE_CONNECT_TIMEOUT }).then(response => {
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
      // A reopened stream does not replay missed events, so check what moved
      // while disconnected. On the very first connect of a session, skip the
      // catch-up poll when passive response tracking already recorded the
      // primary Mailbox and Email baselines from the startup fetch.
      const hadFirstConnect = this.sseHasConnected;
      this.sseHasConnected = true;
      const hasPrimaryBaseline = Boolean(
        this.accountId
        && (this.pollingStates[`${this.accountId}:Mailbox`] !== undefined
          || this.pollingStates[`${this.accountId}:Email`] !== undefined),
      );
      if (hadFirstConnect || !hasPrimaryBaseline) {
        void this.checkForStateChanges();
      }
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
    const delay = Math.min(PushConnection.SSE_RECONNECT_DELAY * 2 ** this.sseConnectFailures, PushConnection.SSE_RETRY_MAX_DELAY);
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
        // Keyed by the server's account ids and type names, so without a prototype.
        const changed: Record<string, Record<string, string>> = Object.create(null);
        for (const [accountId, states] of Object.entries(change.changed)) {
          for (const [type, state] of Object.entries(states)) {
            if (typeof state !== 'string' || !state) continue;
            const key = `${accountId}:${type}`;
            if (this.reportedStates[key] === state) continue;
            (changed[accountId] ??= Object.create(null) as Record<string, string>)[type] = state;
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
      ? Math.max(this.rateLimitedUntil - Date.now(), PushConnection.SSE_RECONNECT_DELAY)
      : PushConnection.SSE_RECONNECT_DELAY;
    if (this.sseReconnectTimeout) clearTimeout(this.sseReconnectTimeout);
    this.sseReconnectTimeout = setTimeout(() => {
      this.sseReconnectTimeout = null;
      if (this.intentionallyDisconnected || !this.sseWanted) return;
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
    }, PushConnection.POLLING_INTERVAL);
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

  protected buildStatePollingRequest(): { using: string[]; methodCalls: Call[] } {
    const using = ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:mail'];
    const methodCalls: Call[] = [];
    for (const acctId of this.pollAccountIds()) {
      methodCalls.push(
        call('Mailbox/get', { accountId: acctId, ids: null, properties: ['id'] }, `mbx:${acctId}`),
        call('Email/get', { accountId: acctId, ids: [], properties: ['id'] }, `eml:${acctId}`),
      );
    }

    // Shared calendars live in other accounts, which SSE never reports either,
    // so every account with calendars is polled, tagged like mail (#2209).
    const calendarAccountIds = new Set<string>();
    if (this.supportsCalendars()) calendarAccountIds.add(this.getCalendarsAccountId());
    for (const acctId of this.pollAccountIds()) {
      if (this.supportsCalendars(acctId)) calendarAccountIds.add(acctId);
    }
    if (calendarAccountIds.size > 0) {
      using.push('urn:ietf:params:jmap:calendars');
      for (const acctId of calendarAccountIds) {
        methodCalls.push(
          call('Calendar/get', { accountId: acctId, ids: null, properties: ['id'] }, `cal:${acctId}`),
          call('CalendarEvent/get', { accountId: acctId, ids: [], properties: ['id'] }, `cev:${acctId}`),
        );
      }
    }

    if (this.supportsSieve()) {
      using.push('urn:ietf:params:jmap:sieve');
      methodCalls.push(
        call('SieveScript/get', { accountId: this.getSieveAccountId(), ids: [], properties: ['id'] }, 'e'),
      );
    }

    return { using, methodCalls };
  }

  /** Map a polled method response back to its (accountId, stateKey). */
  protected resolvePolledState(method: string, callId: unknown): { accountId: string; stateKey: string } | null {
    if (typeof callId === 'string') {
      if (callId.startsWith('mbx:')) return { accountId: callId.slice(4), stateKey: 'Mailbox' };
      if (callId.startsWith('eml:')) return { accountId: callId.slice(4), stateKey: 'Email' };
      if (callId.startsWith('cal:')) return { accountId: callId.slice(4), stateKey: 'Calendar' };
      if (callId.startsWith('cev:')) return { accountId: callId.slice(4), stateKey: 'CalendarEvent' };
    }
    const stateKey = PushConnection.STATE_TYPE_MAP[method];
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
      const response = await this.gated(group, (timeoutMs) =>
        this.authenticatedFetch(this.apiUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ using, methodCalls: group }),
        }, { timeoutMs }),
      { kind: 'background' });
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
      const changedByAccount: Record<string, Record<string, string>> = Object.create(null);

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
    this.stopSSEPingMonitor();
    this.cleanupBrowserEventListeners();
    this.stateChangeCallback = null;
    this.pollingStates = {};
    this.reportedStates = {};
    this.sseHasConnected = false;
  }

  protected startSSEPingMonitor(): void {
    this.stopSSEPingMonitor();
    this.ssePingTimer = setInterval(() => {
      if (Date.now() - this.lastSSEActivity > PushConnection.SSE_PING_TIMEOUT) {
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

  protected stopWatchingConnections: (() => void) | null = null;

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
  protected recycleStaleSSE(): void {
    if (this.intentionallyDisconnected) return;
    if (!this.sseAbortController) return;
    if (Date.now() - this.lastSSEActivity <= PushConnection.SSE_PING_TIMEOUT) return;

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

  /**
   * Stops live updates and keeps what they need to go on. The baseline
   * outlives the pause, so the reconnect afterwards reports what changed
   * meanwhile. Fresh objects: a check still in flight from before belongs to
   * the closed session and is dropped.
   */
  protected pausePush(): void {
    const stateChangeCallback = this.stateChangeCallback;
    const pollingStates = this.pollingStates;
    const reportedStates = this.reportedStates;
    const sseHasConnected = this.sseHasConnected;
    this.closePushNotifications();
    this.stateChangeCallback = stateChangeCallback;
    this.pollingStates = { ...pollingStates };
    this.reportedStates = { ...reportedStates };
    this.sseHasConnected = sseHasConnected;
  }

  protected resumePush(): void {
    if (this.session && this.stateChangeCallback && !this.isPasswordRefused()) this.setupPushNotifications();
  }

  protected setRateLimited(retryAfterMs: number): void {
    this.rateLimitedUntil = Date.now() + retryAfterMs;

    if (this.rateLimitTimeout) {
      clearTimeout(this.rateLimitTimeout);
      this.rateLimitTimeout = null;
    }

    this.rateLimitCallback?.(true, retryAfterMs);

    // Pause live updates until the server's rate-limit window expires.
    this.pausePush();

    // Schedule clearing the rate-limit flag and notifying listeners.
    this.rateLimitTimeout = setTimeout(() => {
      this.rateLimitTimeout = null;
      if (!this.isRateLimited()) {
        this.rateLimitCallback?.(false, 0);
        this.resumePush();
      }
    }, retryAfterMs);
  }

  onStateChange(callback: (change: StateChange) => void): void {
    this.stateChangeCallback = callback;
  }
}
