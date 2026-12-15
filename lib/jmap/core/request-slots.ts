import { RequestNotSentError } from './errors';

/**
 * Holds the client's requests to the server's parallel-request limit (RFC 8620
 * core capability `maxConcurrentRequests`). Stalwart counts every
 * authenticated HTTP request against it, API calls, downloads and uploads
 * alike, and refuses the surplus with 400 jmap:error:limit.
 *
 * Kinds of request:
 * - `user`: what someone is waiting for. The default.
 * - `download`: a blob coming down. It holds its slot until the answer starts.
 * - `upload`: a blob going up. It holds its slot for the whole upload.
 * - `background`: what nobody waits for (counts, polls, start-up work off screen).
 *
 * The rules, for a limit L (a missing or unusable limit counts as 4, the
 * session's own default):
 * 1. Never more requests in flight than L.
 * 2. A user request waits only when all L slots are in use.
 * 3. Kept slot: everything other than user requests holds at most L - K slots,
 *    with K = min(1, L - 1). L = 1: K = 0, so a user request waits behind a
 *    running upload or download; that can't be helped, the server would
 *    refuse it. L = 2: K = 1, one slot for user requests and one for the rest.
 * 4. Uploads hold at most U = max(1, floor(L / 2)) slots:
 *    L = 1: 1, L = 2: 1, L = 3: 1, L = 4: 2, L = 8: 4.
 *    Downloads have no share of their own: they may take any slot but the kept one.
 * 5. Background work starts only when no user request and no download waits.
 * 6. Within a kind, first come first served: a new request never overtakes a
 *    waiting one of its kind.
 * 7. Work-conserving: after every event (a request arrives or ends, a waiter
 *    leaves, the limit changes), every waiter the rules above let start has
 *    started.
 * Among kinds that may start, user requests go first, then downloads, then
 * uploads, then background work.
 */
export type SlotKind = 'user' | 'download' | 'upload' | 'background';

export const SLOT_KINDS: readonly SlotKind[] = ['user', 'download', 'upload', 'background'];

export type SlotCounts = Record<SlotKind, number>;

/** The limit to schedule by: a number of at least 1, else the session's default of 4. */
export function usableLimit(value: unknown): number {
  const limit = Math.floor(Number(value));
  return Number.isFinite(limit) && limit >= 1 ? limit : 4;
}

/** Slots kept for user requests (rule 3). */
export function keptSlots(limit: number): number {
  return Math.min(1, limit - 1);
}

/** Uploads in flight at most (rule 4). */
export function uploadCap(limit: number): number {
  return Math.max(1, Math.floor(limit / 2));
}

/** Whether one more request of `kind` may start with `inFlight` running (rules 1 to 5). */
function mayStart(kind: SlotKind, limit: number, inFlight: SlotCounts, waiting: SlotCounts): boolean {
  const total = inFlight.user + inFlight.download + inFlight.upload + inFlight.background;
  if (total >= limit) return false;
  if (kind === 'user') return true;
  if (total - inFlight.user >= limit - keptSlots(limit)) return false;
  if (kind === 'upload') return inFlight.upload < uploadCap(limit);
  if (kind === 'background') return waiting.user === 0 && waiting.download === 0;
  return true;
}

/**
 * Which waiters start now, in order, as kinds: the shell starts the first
 * waiter of each kind named, in arrival order (rule 6). Pure: no timers, no
 * promises.
 */
export function decide(limit: number, inFlight: SlotCounts, waiting: SlotCounts): SlotKind[] {
  const running = { ...inFlight };
  const queued = { ...waiting };
  const starts: SlotKind[] = [];
  for (;;) {
    const kind = SLOT_KINDS.find((k) => queued[k] > 0 && mayStart(k, limit, running, queued));
    if (!kind) return starts;
    starts.push(kind);
    running[kind]++;
    queued[kind]--;
  }
}

export interface SlotOptions {
  kind?: SlotKind;
  /**
   * How long the request may wait for a slot, counted from its arrival. One
   * that waited longer was never sent and fails with RequestNotSentError.
   */
  waitDeadlineMs?: number;
  /** Aborting while queued leaves the queue at once. */
  signal?: AbortSignal;
}

interface Waiter {
  start: () => void;
}

export class RequestSlots {
  private readonly inFlight: SlotCounts = { user: 0, download: 0, upload: 0, background: 0 };
  private readonly waiting: Record<SlotKind, Waiter[]> = { user: [], download: [], upload: [], background: [] };

  /** `limit` is read at every event; call limitChanged() when it changes. */
  constructor(private readonly limit: () => unknown) {}

  /** `send` gets how long the request waited for its slot, in ms. */
  run<T>(send: (waitedMs: number) => Promise<T>, options: SlotOptions = {}): Promise<T> {
    const kind = options.kind ?? 'user';
    const { waitDeadlineMs, signal } = options;
    if (signal?.aborted) return Promise.reject(signal.reason ?? abortError());
    const arrivedAt = Date.now();
    return new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let listening = false;
      const detach = () => {
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
        if (listening) signal?.removeEventListener('abort', onAbort);
        listening = false;
      };
      const leave = (error: unknown) => {
        const queue = this.waiting[kind];
        const index = queue.indexOf(waiter);
        if (index < 0) return;
        queue.splice(index, 1);
        detach();
        reject(error);
        this.schedule();
      };
      const onAbort = () => leave(signal?.reason ?? abortError());
      const waiter: Waiter = {
        start: () => {
          detach();
          this.inFlight[kind]++;
          let result: Promise<T>;
          try {
            result = send(Date.now() - arrivedAt);
          } catch (error) {
            result = Promise.reject(error);
          }
          result.then(resolve, reject).finally(() => {
            this.inFlight[kind]--;
            this.schedule();
          });
        },
      };
      this.waiting[kind].push(waiter);
      this.schedule();
      // Started at once: no wait to bound, nothing to leave.
      if (!this.waiting[kind].includes(waiter)) return;
      if (waitDeadlineMs !== undefined) {
        timer = setTimeout(() => leave(new RequestNotSentError(waitDeadlineMs)), waitDeadlineMs);
      }
      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
        listening = true;
      }
    });
  }

  /** The session's limit changed: start what now fits. */
  limitChanged(): void {
    this.schedule();
  }

  private schedule(): void {
    const waiting = Object.fromEntries(SLOT_KINDS.map((k) => [k, this.waiting[k].length])) as SlotCounts;
    for (const kind of decide(usableLimit(this.limit()), this.inFlight, waiting)) {
      this.waiting[kind].shift()?.start();
    }
  }
}

function abortError(): Error {
  const error = new Error('The request was aborted');
  error.name = 'AbortError';
  return error;
}
