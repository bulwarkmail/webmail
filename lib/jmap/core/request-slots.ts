import { RequestTimeoutError } from './errors';

/**
 * Holds the client's requests to the server's parallel-request ceiling (RFC
 * 8620 core capability `maxConcurrentRequests`). Stalwart counts every
 * authenticated HTTP request against it, API calls, downloads and uploads
 * alike, and refuses the surplus with 400 jmap:error:limit.
 *
 * Three kinds share the slots:
 * - `user`: what someone is waiting for, the default. It goes first.
 * - `transfer`: downloads and uploads. They hold at most half the slots, so a
 *   large attachment or a page of inline images doesn't hold up a click.
 * - `background`: counts, polls, prefetch and other work nobody waits on.
 *   It goes last.
 * Transfers and background work together leave one slot for user requests
 * whenever the ceiling is above one.
 */
export type SlotKind = 'user' | 'transfer' | 'background';

export interface SlotOptions {
  kind?: SlotKind;
  /** Covers the wait for a slot and the request itself; `send` gets what is left. */
  timeoutMs?: number;
  /** Aborting while queued leaves the queue at once. */
  signal?: AbortSignal;
}

interface Waiter {
  kind: SlotKind;
  start: () => void;
}

const ORDER: SlotKind[] = ['user', 'transfer', 'background'];

export class RequestSlots {
  private readonly held: Record<SlotKind, number> = { user: 0, transfer: 0, background: 0 };
  private readonly waiting: Record<SlotKind, Waiter[]> = { user: [], transfer: [], background: [] };

  /** `limit` is read on every start, so a new session's value applies at once. */
  constructor(private readonly limit: () => number) {}

  run<T>(send: (remainingMs: number | undefined) => Promise<T>, options: SlotOptions = {}): Promise<T> {
    const kind = options.kind ?? 'user';
    const { timeoutMs, signal } = options;
    if (signal?.aborted) return Promise.reject(signal.reason ?? abortError());
    const startedAt = Date.now();
    const go = (): Promise<T> => {
      this.held[kind]++;
      const remaining = timeoutMs === undefined ? undefined : Math.max(0, timeoutMs - (Date.now() - startedAt));
      let result: Promise<T>;
      try {
        result = send(remaining);
      } catch (error) {
        result = Promise.reject(error);
      }
      return result.finally(() => {
        this.held[kind]--;
        this.dispatch();
      });
    };
    // Nothing of its kind or a more urgent one waits: start in this tick, as callers expect.
    if (!this.hasWaiting(kind) && this.admits(kind)) return go();

    return new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const leave = () => {
        const queue = this.waiting[kind];
        const index = queue.indexOf(waiter);
        if (index >= 0) queue.splice(index, 1);
        if (timer !== undefined) clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      };
      const onAbort = () => {
        leave();
        reject(signal?.reason ?? abortError());
      };
      const waiter: Waiter = {
        kind,
        start: () => {
          leave();
          go().then(resolve, reject);
        },
      };
      this.waiting[kind].push(waiter);
      if (timeoutMs !== undefined) {
        timer = setTimeout(() => {
          leave();
          reject(new RequestTimeoutError(timeoutMs));
        }, timeoutMs);
      }
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  /** Whether a request of `kind` may start now. */
  private admits(kind: SlotKind): boolean {
    const ceiling = this.ceiling();
    const { user, transfer, background } = this.held;
    if (user + transfer + background >= ceiling) return false;
    if (kind === 'user') return true;
    // One slot stays free for user requests when there is more than one.
    if (ceiling > 1 && transfer + background >= ceiling - 1) return false;
    if (kind === 'transfer') return transfer < Math.max(1, Math.floor(ceiling / 2));
    return true;
  }

  /** Whether a request of `kind` or a more urgent one is queued. */
  private hasWaiting(kind: SlotKind): boolean {
    for (const k of ORDER) {
      if (this.waiting[k].length > 0) return true;
      if (k === kind) return false;
    }
    return false;
  }

  /** Starts queued requests, most urgent first, while they fit. */
  private dispatch(): void {
    for (;;) {
      const next = ORDER.map((kind) => this.waiting[kind][0]).find((waiter) => waiter && this.admits(waiter.kind));
      if (!next) return;
      next.start();
    }
  }

  private ceiling(): number {
    const value = Number(this.limit());
    return Number.isFinite(value) && value >= 1 ? Math.floor(value) : 1;
  }
}

function abortError(): Error {
  const error = new Error('The request was aborted');
  error.name = 'AbortError';
  return error;
}
