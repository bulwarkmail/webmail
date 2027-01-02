// The plugin hook bus: one HookBus per hook, the timeouts a handler runs
// under, and the circuit breaker that disables a plugin whose handlers keep
// failing. The buses themselves, one per hook, are in plugin-hooks.ts.

import type { Disposable } from './plugin-types';

// ─── Error Tracker (Circuit Breaker) ─────────────────────────

interface ErrorRecord {
  timestamps: number[];
  disabled: boolean;
}

const ERROR_THRESHOLD = 3;
const ERROR_WINDOW_MS = 60_000;

class PluginErrorTracker {
  private records = new Map<string, ErrorRecord>();
  private onAutoDisable?: (pluginId: string, error: unknown) => void;

  setAutoDisableCallback(cb: (pluginId: string, error: unknown) => void): void {
    this.onAutoDisable = cb;
  }

  record(pluginId: string, error: unknown): void {
    if (error instanceof HookFrameGoneError) return;
    const now = Date.now();
    let rec = this.records.get(pluginId);
    if (!rec) {
      rec = { timestamps: [], disabled: false };
      this.records.set(pluginId, rec);
    }

    // Prune old timestamps
    rec.timestamps = rec.timestamps.filter(t => now - t < ERROR_WINDOW_MS);
    rec.timestamps.push(now);

    console.error(`[plugin:${pluginId}] Hook error:`, error);

    if (rec.timestamps.length >= ERROR_THRESHOLD && !rec.disabled) {
      rec.disabled = true;
      console.error(`[plugin:${pluginId}] Auto-disabled after ${ERROR_THRESHOLD} errors in ${ERROR_WINDOW_MS / 1000}s`);
      this.onAutoDisable?.(pluginId, error);
    }
  }

  isDisabled(pluginId: string): boolean {
    return this.records.get(pluginId)?.disabled ?? false;
  }

  reset(pluginId: string): void {
    this.records.delete(pluginId);
  }

  resetAll(): void {
    this.records.clear();
  }
}

export const pluginErrorTracker = new PluginErrorTracker();

// ─── Timeout Helper ──────────────────────────────────────────

export const DEFAULT_TIMEOUT_MS = 5000;
// Intercept hooks frequently block on user confirmation modals (send,
// reply-all, mailto, attachment upload), so they need a much longer budget
// than observer / transform hooks.
const INTERCEPT_TIMEOUT_MS = 60_000;

/**
 * The longest a hook may stay waiting on a dialog or an OS prompt, from its start. A
 * person answers well within this. A plugin whose dialog is never answered, or a call the
 * OS never finishes, must not hold mail rendering or a send forever.
 */
const HELD_HOOK_DEADLINE_MS = 10 * 60_000;

class HookTimeoutError extends Error {}

/**
 * The sandbox stopped waiting for a handler's answer; the handler may still be running.
 * `answered` resolves if it ends after all, or its frame goes away.
 */
export class HookNoAnswerError extends Error {
  constructor(hookName: string, readonly answered: Promise<void> = new Promise(() => {})) {
    super(`hook ${hookName} got no answer`);
  }
}

/** The call's frame was taken down while it waited: it fails, and says nothing about the plugin. */
export class HookFrameGoneError extends Error {}

/** Tells the hook timer when a plugin is waiting on the user. */
export interface HookDialogGate {
  /** True while the plugin has a dialog open or queued. */
  hasOpenDialog(pluginId: string): boolean;
  /** Calls `cb` once the plugin has no dialog left; returns an unsubscribe. */
  whenDialogsClosed(pluginId: string, cb: () => void): () => void;
}

let dialogGate: HookDialogGate | null = null;

/** Holds plugins' confirms during interceptOutcomeTogether (host-dialog.ts gatherConfirms; the loader sets it). */
export type ConfirmGatherer = (pluginIds: readonly string[], onHeld: () => void) => { waiting(): number; flush(): void; cancel(): void; end(): void };
let confirmGatherer: ConfirmGatherer | null = null;
export function setConfirmGatherer(gatherer: ConfirmGatherer | null): void {
  confirmGatherer = gatherer;
}

/**
 * A handler that asks the user something (a PGP passphrase inside
 * onRenderEmailBody) is not hung. The loader passes the dialog queue in here
 * so the timer stops while that plugin has a dialog open and starts over with
 * the full budget once the user has answered (#1302).
 */
export function setHookDialogGate(gate: HookDialogGate | null): void {
  dialogGate = gate;
}

/** Notified when a plugin vetoes a user action (#2177). */
export type HookVetoNotifier = (pluginId: string) => void;
let vetoNotifier: HookVetoNotifier | null = null;
export function setHookVetoNotifier(notifier: HookVetoNotifier | null): void {
  vetoNotifier = notifier;
}

/** `sinceSign`: how long ago the plugin last showed it is still at work; the budget counts from there. */
function withTimeout<T>(pluginId: string, promise: T | Promise<T>, ms: number = DEFAULT_TIMEOUT_MS, sinceSign?: (pluginId: string) => number): Promise<T> {
  if (!(promise instanceof Promise)) return Promise.resolve(promise);
  return new Promise<T>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let stopWaiting: (() => void) | undefined;
    const started = Date.now();
    const arm = () => {
      stopWaiting = undefined;
      timer = setTimeout(expire, ms);
    };
    const expire = () => {
      const quiet = sinceSign?.(pluginId) ?? Infinity;
      if (quiet < ms) {
        timer = setTimeout(expire, ms - quiet);
        return;
      }
      if (dialogGate?.hasOpenDialog(pluginId)) {
        // One deadline from the start, however often holds come and go. A bus with a
        // longer budget of its own has at least that.
        deadline ??= setTimeout(() => {
          settle();
          reject(new HookTimeoutError(`Hook still waiting on the user after ${Date.now() - started}ms`));
        }, Math.max(0, started + Math.max(HELD_HOOK_DEADLINE_MS, ms) - Date.now()));
        stopWaiting = dialogGate.whenDialogsClosed(pluginId, arm);
        return;
      }
      clearTimeout(deadline);
      reject(new HookTimeoutError(`Hook timed out after ${ms}ms`));
    };
    const settle = () => {
      clearTimeout(timer);
      clearTimeout(deadline);
      stopWaiting?.();
    };
    arm();
    promise.then(
      (val) => { settle(); resolve(val); },
      (err) => { settle(); reject(err); },
    );
  });
}

// ─── HookBus ─────────────────────────────────────────────────

/**
 * What a `takeOver` hook decided: `default` lets the host do its own thing,
 * `handled` means a plugin did it, `aborted` means a plugin stopped it on
 * purpose (failed, or the user cancelled a prompt), and `failed` means a
 * handler threw or timed out.
 */
export type TakeOverOutcome = 'default' | 'handled' | 'aborted' | 'failed';

/**
 * The first argument of each `takeOver` handler that runs right now
 * (onComposeSend), by plugin: a raw send from one of them completes the
 * composer's send (offline outbox, #523).
 */
const runningTakeOvers = new Map<string, Array<{ request: unknown }>>();

/** Whether a `takeOver` handler of `pluginId` runs right now, with a request that `matches`. */
export function pluginRunsTakeOver(pluginId: string, matches: (request: unknown) => boolean = () => true): boolean {
  return (runningTakeOvers.get(pluginId) ?? []).some(({ request }) => matches(request));
}

/**
 * The first argument of each `takeOver` a plugin ran out of time on, while
 * its handler may still run: what that one sends later belongs to nothing
 * the user is waiting for any more.
 */
const givenUpTakeOvers = new Map<string, Set<{ request: unknown }>>();

/** Whether `pluginId` was given up on with a request that `matches`, and may still be working on it. */
export function hasGivenUpTakeOver(pluginId: string, matches: (request: unknown) => boolean): boolean {
  return [...givenUpTakeOvers.get(pluginId) ?? []].some(({ request }) => matches(request));
}

/** The plugin's frame is gone: nothing of it runs any more. */
export function forgetGivenUpTakeOvers(pluginId: string): void {
  givenUpTakeOvers.delete(pluginId);
}

function noteGivenUp(pluginId: string, request: unknown, running: unknown): void {
  const entries = givenUpTakeOvers.get(pluginId) ?? new Set();
  givenUpTakeOvers.set(pluginId, entries);
  const entry = { request };
  entries.add(entry);
  const done = () => { entries.delete(entry); };
  void Promise.resolve(running).then(done, (err: unknown) => {
    if (err instanceof HookNoAnswerError) void err.answered.then(done);
    else done();
  });
}

/** A handler returns `{ abort: true }` to stop a `takeOver` operation. */
function isAbortResult(value: unknown): value is { abort: true } {
  return typeof value === 'object' && value !== null && (value as { abort?: unknown }).abort === true;
}


interface HookEntry<T extends (...args: never[]) => unknown> {
  pluginId: string;
  handler: T;
  order: number;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export class HookBus<T extends (...args: any[]) => any> {
  private handlers: HookEntry<T>[] = [];

  /**
   * @param timeoutMs Per-handler budget for `emit` / `emitSync` / `transform`.
   *   Defaults to 5s; a bus whose handlers legitimately do network work sets
   *   its own (see `onBeforeBlobUpload`). `intercept` keeps its own longer
   *   budget because those hooks block on user dialogs.
   * @param opts.failClosed For intercepts guarding an action that can't be
   *   taken back (sending mail): a handler that throws or runs out of time,
   *   or whose plugin is turned off for its errors, cancels the action
   *   instead of letting it through.
   * @param opts.onChange Called when handlers come or go, for UI that asked
   *   the bus before a plugin started (row badges).
   * @param opts.interceptTimeoutMs For intercepts nobody waits on a user for
   *   (a reminder about to be shown): the per-handler budget of `intercept`
   *   instead of the long one for confirmation dialogs.
   * @param opts.answer For intercepts whose handlers may also change the
   *   action (onBeforeEmailSend's `{ subject }`): turns an answer other than
   *   false into changes made to the first argument, which the caller and
   *   the handlers after it see; undefined ignores it, a throw fails it.
   * @param opts.errorsExpected For handlers that depend on somebody else's
   *   server (a sender's picture): an error is logged, but doesn't count
   *   towards turning the plugin off.
   * @param opts.sinceSign For transforms that move a file: how long ago the
   *   plugin last reported progress. The budget counts from there.
   * @param opts.nullPasses For transforms where null means "nothing from me"
   *   (a sender's picture): it keeps what the handlers before it answered.
   */
  constructor(
    private readonly timeoutMs: number = DEFAULT_TIMEOUT_MS,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private readonly opts: { failClosed?: boolean; onChange?: () => void; interceptTimeoutMs?: number; silentVeto?: boolean; nullPasses?: boolean; errorsExpected?: boolean; sinceSign?: (pluginId: string) => number; answer?: (result: unknown, value: any) => object | undefined } = {},
  ) {}

  private noteError(pluginId: string, err: unknown): void {
    if (!this.opts.errorsExpected) pluginErrorTracker.record(pluginId, err);
    else if (!(err instanceof HookFrameGoneError)) console.error(`[plugin:${pluginId}] Hook error:`, err);
  }

  private setHandlers(next: HookEntry<T>[]): void {
    const changed = next.length !== this.handlers.length;
    this.handlers = next;
    if (changed) this.opts.onChange?.();
  }

  register(pluginId: string, handler: T, order: number = 100): Disposable {
    const entry: HookEntry<T> = { pluginId, handler, order };
    this.setHandlers([...this.handlers, entry].sort((a, b) => a.order - b.order));
    return {
      dispose: () => {
        this.setHandlers(this.handlers.filter(h => h !== entry));
      },
    };
  }

  /** Remove all handlers for a given plugin */
  removePlugin(pluginId: string): void {
    this.setHandlers(this.handlers.filter(h => h.pluginId !== pluginId));
  }

  /** Remove all handlers */
  clear(): void {
    this.setHandlers([]);
  }

  get size(): number {
    return this.handlers.length;
  }

  /** The plugins with a handler here, each once, in handler order. */
  pluginIds(): string[] {
    return [...new Set(this.handlers.map((h) => h.pluginId))];
  }

  /** Whether a plugin other than `pluginId` has a handler here. */
  hasHandlersBesides(pluginId: string | undefined): boolean {
    return this.handlers.some((h) => h.pluginId !== pluginId);
  }

  /** Fire all handlers (observer pattern - no return values used) */
  async emit(...args: Parameters<T>): Promise<void> {
    for (const { pluginId, handler } of this.handlers) {
      if (pluginErrorTracker.isDisabled(pluginId)) continue;
      try {
        await withTimeout(pluginId, handler(...args), this.timeoutMs);
      } catch (err) {
        this.noteError(pluginId, err);
      }
    }
  }

  /** Synchronous emit for performance-critical paths */
  emitSync(...args: Parameters<T>): void {
    for (const { pluginId, handler } of this.handlers) {
      if (pluginErrorTracker.isDisabled(pluginId)) continue;
      try {
        const result: unknown = handler(...args);
        // Nobody waits for it, but its failure counts like any other.
        if (result instanceof Promise) result.catch((err: unknown) => this.noteError(pluginId, err));
      } catch (err) {
        this.noteError(pluginId, err);
      }
    }
  }

  /** Observer emit to one plugin's handlers only. */
  async emitTo(pluginId: string, ...args: Parameters<T>): Promise<void> {
    for (const { pluginId: owner, handler } of this.handlers) {
      if (owner !== pluginId || pluginErrorTracker.isDisabled(owner)) continue;
      try {
        await withTimeout(owner, handler(...args), this.timeoutMs);
      } catch (err) {
        this.noteError(owner, err);
      }
    }
  }

  /** Fire handlers as interceptors - any returning false cancels the operation */
  async intercept(...args: Parameters<T>): Promise<boolean> {
    return (await this.interceptOutcome(...args)) === 'allowed';
  }

  /** Applies a handler's answer to the first argument (opts.answer); true when it changed it. */
  private takeAnswer(result: unknown, value: unknown): boolean {
    const change = this.opts.answer?.(result, value);
    if (change === undefined || typeof value !== 'object' || value === null) return false;
    const target = value as Record<string, unknown>;
    if (Object.entries(change).every(([key, next]) => target[key] === next)) return false;
    Object.assign(target, change);
    return true;
  }

  /**
   * Like `intercept`, but says why an operation was stopped: `vetoed` when a
   * handler said no (it is expected to have told the user), `failed` when a
   * fail-closed bus stopped it because a handler threw or ran out of time.
   */
  async interceptOutcome(...args: Parameters<T>): Promise<'allowed' | 'vetoed' | 'failed'> {
    for (const { pluginId, handler } of this.handlers) {
      if (pluginErrorTracker.isDisabled(pluginId)) {
        if (this.opts.failClosed) return 'failed';
        continue;
      }
      try {
        const budget = this.opts.interceptTimeoutMs ?? Math.max(this.timeoutMs, INTERCEPT_TIMEOUT_MS);
        const result = await withTimeout(pluginId, handler(...args), budget);
        if (result === false) {
          if (!this.opts.silentVeto) vetoNotifier?.(pluginId);
          return 'vetoed';
        }
        this.takeAnswer(result, args[0]);
      } catch (err) {
        this.noteError(pluginId, err);
        if (this.opts.failClosed) return 'failed';
      }
    }
    return 'allowed';
  }

  /**
   * Like `interceptOutcome`, with the handlers run together, and the plain
   * confirms they ask held until every handler still running waits on one:
   * then they show as one dialog (host-dialog.ts gatherConfirms). One message
   * gets one confirmation however many plugins ask. A handler that says no
   * or fails answers the held confirms with no. Without a gatherer (tests,
   * the sandbox not loaded) or with one handler: as interceptOutcome.
   */
  async interceptOutcomeTogether(...args: Parameters<T>): Promise<'allowed' | 'vetoed' | 'failed'> {
    const active = this.handlers.filter(({ pluginId }) => !pluginErrorTracker.isDisabled(pluginId));
    if (this.opts.failClosed && active.length < this.handlers.length) return 'failed';
    if (!confirmGatherer || active.length < 2) return this.interceptOutcome(...args);
    const first = await this.runTogether(active, args, false);
    if (first.outcome !== 'allowed' || !first.changedBy) return first.outcome;
    // The others were asked about the message before a handler changed it
    // (opts.answer): they are asked again about the one that goes.
    return (await this.runTogether(active.filter((entry) => entry !== first.changedBy), args, true)).outcome;
  }

  /** One round of interceptOutcomeTogether; `changed`: an earlier round changed the first argument, so no handler may change it again. */
  private async runTogether(active: HookEntry<T>[], args: Parameters<T>, changed: boolean): Promise<{ outcome: 'allowed' | 'vetoed' | 'failed'; changedBy: HookEntry<T> | null }> {
    const gatherer = confirmGatherer;
    if (!gatherer) return { outcome: await this.interceptOutcome(...args), changedBy: null };
    const state: { outcome: 'allowed' | 'vetoed' | 'failed'; vetoedBy: string | null } = { outcome: 'allowed', vetoedBy: null };
    let running = active.length;
    let changedBy: HookEntry<T> | null = null;
    const budget = this.opts.interceptTimeoutMs ?? Math.max(this.timeoutMs, INTERCEPT_TIMEOUT_MS);
    // Called once a confirm is held and when a handler ends: both after `gathering` is set.
    const check = () => {
      if (state.outcome !== 'allowed') gathering.cancel();
      else if (gathering.waiting() > 0 && gathering.waiting() >= running) gathering.flush();
    };
    const gathering = gatherer(active.map(({ pluginId }) => pluginId), () => queueMicrotask(check));
    try {
      await Promise.all(active.map(async (entry) => {
        const { pluginId, handler } = entry;
        try {
          const result = await withTimeout(pluginId, handler(...args), budget);
          if (result === false && state.outcome === 'allowed') {
            state.outcome = 'vetoed';
            state.vetoedBy = pluginId;
          }
          // Run together, a second change was made without seeing the first.
          if (result !== false && this.takeAnswer(result, args[0])) {
            if ((changed || changedBy) && state.outcome === 'allowed') state.outcome = 'failed';
            changedBy = entry;
          }
        } catch (err) {
          this.noteError(pluginId, err);
          if (this.opts.failClosed && state.outcome === 'allowed') state.outcome = 'failed';
        } finally {
          running -= 1;
          check();
        }
      }));
    } finally {
      gathering.end();
    }
    if (state.outcome === 'vetoed' && state.vetoedBy && !this.opts.silentVeto) vetoNotifier?.(state.vetoedBy);
    return { outcome: state.outcome, changedBy };
  }

  /**
   * Fire handlers that may take an operation over (see `onComposeSend`).
   * Unlike `intercept`, this fails closed: a handler that throws or runs out
   * of time stops the operation instead of letting the host's default run,
   * which for a send would put an unsigned message on the wire (#1207). So
   * does a plugin turned off for its errors. A failure here counts towards
   * that, and the plugin then holds mail until the user has decided about it
   * (lib/plugin-send-guards.ts): the caller asks that before each send.
   */
  async takeOver(...args: Parameters<T>): Promise<TakeOverOutcome> {
    for (const { pluginId, handler } of this.handlers) {
      if (pluginErrorTracker.isDisabled(pluginId)) return 'failed';
      let result: unknown;
      let running: unknown;
      const entry = { request: args[0] as unknown };
      runningTakeOvers.set(pluginId, [...runningTakeOvers.get(pluginId) ?? [], entry]);
      try {
        running = handler(...args);
        result = await withTimeout(pluginId, running, Math.max(this.timeoutMs, INTERCEPT_TIMEOUT_MS));
      } catch (err) {
        if (err instanceof HookTimeoutError) noteGivenUp(pluginId, args[0], running);
        this.noteError(pluginId, err);
        return 'failed';
      } finally {
        const left = (runningTakeOvers.get(pluginId) ?? []).filter((other) => other !== entry);
        if (left.length > 0) runningTakeOvers.set(pluginId, left);
        else runningTakeOvers.delete(pluginId);
      }
      if (result === false) return 'handled';
      if (isAbortResult(result)) return 'aborted';
    }
    return 'default';
  }

  /**
   * For "before" hooks whose handlers may stop an action (return `false`) or
   * change what it does (return a value). Handlers run once each, in order,
   * with the intercept budget; `accept` turns a return value into the next
   * value, or returns undefined to ignore it. A fail-closed bus needs an accepted
   * value from each handler. Other buses skip handlers that fail. Skip plugins
   * that have their own handler for this action elsewhere.
   */
  async interceptWithValue<V>(
    initial: V,
    accept: (result: unknown, current: V) => V | undefined,
    opts: { timeoutMs?: number; skipPluginId?: string; skipPluginIds?: readonly string[] } = {},
  ): Promise<{ allowed: false } | { allowed: true; value: V }> {
    const budget = opts.timeoutMs ?? Math.max(this.timeoutMs, INTERCEPT_TIMEOUT_MS);
    let value = initial;
    for (const { pluginId, handler } of this.handlers) {
      if (pluginId === opts.skipPluginId || opts.skipPluginIds?.includes(pluginId)) continue;
      if (pluginErrorTracker.isDisabled(pluginId)) {
        if (this.opts.failClosed) return { allowed: false };
        continue;
      }
      let result: unknown;
      try {
        result = await withTimeout(pluginId, (handler as (v: V) => unknown)(value), budget);
      } catch (err) {
        this.noteError(pluginId, err);
        if (this.opts.failClosed) return { allowed: false };
        continue;
      }
      if (result === false) {
        if (!this.opts.silentVeto) vetoNotifier?.(pluginId);
        return { allowed: false };
      }
      const next = result === undefined || result === null || result === true ? undefined : accept(result, value);
      if (next === undefined && this.opts.failClosed) return { allowed: false };
      if (next !== undefined) value = next;
    }
    return { allowed: true, value };
  }

  /**
   * Ask every handler at once, each with the same initial value, and keep
   * each answer with the plugin that gave it, for hooks whose results the
   * host shows per plugin (onProvideSearchResults): the plugins asked, in
   * their order, each with its answer to come, so the host can show one as
   * soon as it comes and knows who it still waits for. A handler that throws
   * or runs out of time answers null.
   */
  collect<V>(initial: V, ...rest: unknown[]): { pluginId: string; answer: Promise<{ value: unknown } | null> }[] {
    const asked = this.handlers.filter(({ pluginId }) => !pluginErrorTracker.isDisabled(pluginId));
    return asked.map(({ pluginId, handler }) => ({
      pluginId,
      answer: (async () => {
        try {
          const value: unknown = await withTimeout(pluginId, handler(initial, ...rest), this.timeoutMs);
          return { value };
        } catch (err) {
          this.noteError(pluginId, err);
          return null;
        }
      })(),
    }));
  }

  /** What a transform handler's answer makes of `current`. */
  private transformed<V>(current: V, result: unknown): V {
    if (result === undefined || result === false || (result === null && this.opts.nullPasses)) return current;
    return result as V;
  }

  /**
   * The transform chain for something the user waits for (a list's first
   * paint): resolves with the chain's result when it is done within
   * `budgetMs`, else with what the handlers done so far made of it (the
   * chain keeps its order) and `late`, the whole chain's result to come.
   * One slow plugin then holds nothing; its change comes when it is ready.
   */
  async transformInTime<V>(initial: V, budgetMs: number, ...rest: unknown[]): Promise<{ value: V; late: Promise<V> | null }> {
    if (this.handlers.length === 0) return { value: initial, late: null };
    let soFar = initial;
    let done = false;
    const chain = (async () => {
      for (const { pluginId, handler } of this.handlers) {
        if (pluginErrorTracker.isDisabled(pluginId)) continue;
        try {
          soFar = this.transformed(soFar, await withTimeout(pluginId, handler(soFar, ...rest), this.timeoutMs));
        } catch (err) {
          this.noteError(pluginId, err);
        }
      }
      done = true;
      return soFar;
    })();
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([chain, new Promise<void>((resolve) => { timer = setTimeout(resolve, budgetMs); })]);
    clearTimeout(timer);
    return done ? { value: soFar, late: null } : { value: soFar, late: chain };
  }

  /** Fire handlers as transforms - each receives the output of the previous */
  async transform<V>(initial: V, ...rest: unknown[]): Promise<V> {
    return (await this.transformOutcome(initial, ...rest)).value;
  }

  /**
   * Like `transform`, and says which plugins' handlers threw or ran out of
   * time (their part of the value is missing): a caller that took something
   * out for a handler to put back can keep the old one for those.
   */
  async transformOutcome<V>(initial: V, ...rest: unknown[]): Promise<{ value: V; failed: string[] }> {
    let value = initial;
    const failed: string[] = [];
    for (const { pluginId, handler } of this.handlers) {
      if (pluginErrorTracker.isDisabled(pluginId)) continue;
      try {
        value = this.transformed(value, await withTimeout(pluginId, handler(value, ...rest), this.timeoutMs, this.opts.sinceSign));
      } catch (err) {
        this.noteError(pluginId, err);
        if (!failed.includes(pluginId)) failed.push(pluginId);
      }
    }
    return { value, failed };
  }
}
