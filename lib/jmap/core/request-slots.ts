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
 *    This follows from rules 2 and 3 and the order below: a user request
 *    waits only when every slot is in use, and a download only when that or
 *    the non-user share is full, which stop background work too.
 * 6. Within a kind, first come first served: a new request never overtakes a
 *    waiting one of its kind.
 * 7. Work-conserving: after every event (a request arrives or ends, a waiter
 *    leaves, the limit changes), every waiter the rules above let start has
 *    started.
 * Among kinds that may start, user requests go first, then downloads, then
 * uploads, then background work. At L = 2 an upload holds the one non-user
 * slot, so downloads (inline images) wait for it to finish.
 *
 * Deadlines: a user request's deadline counts its wait for a slot (someone is
 * waiting); every other kind's runs from the slot, so a queued upload or
 * import doesn't lose time it used to have. A request whose deadline counts
 * the wait is sent only with at least minWireMs of it left (the smaller of
 * 10 s and a third of the deadline): a JMAP round trip on a slow link takes
 * seconds, and one sent with less would time out on the wire, where whether
 * it reached the server can't be told. Otherwise it fails as
 * RequestNotSentError. The check runs when it would start, against the
 * clock, so a page that was frozen or hidden (timers held back) judges its
 * waiters by the time that really passed: one past its deadline fails as not
 * sent, one with enough left goes.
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

/** Whether one more request of `kind` may start with `inFlight` running (rules 1 to 4; 5 follows). */
function mayStart(kind: SlotKind, limit: number, inFlight: SlotCounts): boolean {
  const total = inFlight.user + inFlight.download + inFlight.upload + inFlight.background;
  if (total >= limit) return false;
  if (kind === 'user') return true;
  if (total - inFlight.user >= limit - keptSlots(limit)) return false;
  if (kind === 'upload') return inFlight.upload < uploadCap(limit);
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
    const kind = SLOT_KINDS.find((k) => queued[k] > 0 && mayStart(k, limit, running));
    if (!kind) return starts;
    starts.push(kind);
    running[kind]++;
    queued[kind]--;
  }
}

/** The least of a counted deadline a request must have left to be sent. */
export function minWireMs(timeoutMs: number): number {
  return Math.min(10_000, timeoutMs / 3);
}

export interface SlotOptions {
  kind?: SlotKind;
  /**
   * The request's deadline. A user request's counts from its arrival, the
   * wait for a slot included; every other kind's from its slot.
   */
  timeoutMs?: number;
  /** Count the wait for a kind that doesn't by default (the keep-alive echo). */
  deadlineCountsWait?: boolean;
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

  /** `send` gets the deadline left for the wire, or undefined without one. */
  run<T>(send: (timeoutMs: number | undefined) => Promise<T>, options: SlotOptions = {}): Promise<T> {
    const kind = options.kind ?? 'user';
    const { timeoutMs, signal } = options;
    const countsWait = timeoutMs !== undefined && (options.deadlineCountsWait ?? kind === 'user');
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
          let wire = timeoutMs;
          if (countsWait && timeoutMs !== undefined) {
            wire = timeoutMs - (Date.now() - arrivedAt);
            // Too little left to be worth sending: it fails as never sent.
            if (wire < minWireMs(timeoutMs)) {
              reject(new RequestNotSentError(timeoutMs));
              return;
            }
          }
          this.inFlight[kind]++;
          let result: Promise<T>;
          try {
            result = send(wire);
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
      if (countsWait && timeoutMs !== undefined) {
        timer = setTimeout(() => leave(new RequestNotSentError(timeoutMs)), timeoutMs - minWireMs(timeoutMs));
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

  /**
   * Starts one waiter at a time, deciding again after each: a send that
   * queued another request in the same tick only changes what comes next.
   */
  private schedule(): void {
    for (;;) {
      const waiting = Object.fromEntries(SLOT_KINDS.map((k) => [k, this.waiting[k].length])) as SlotCounts;
      const [kind] = decide(usableLimit(this.limit()), this.inFlight, waiting);
      if (!kind) return;
      this.waiting[kind].shift()?.start();
    }
  }
}

function abortError(): Error {
  const error = new Error('The request was aborted');
  error.name = 'AbortError';
  return error;
}
