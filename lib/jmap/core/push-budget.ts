/**
 * Per-tab push stream budget (#702). Every logged-in account is its own client
 * and each one holds its push stream open as a long-lived fetch - one pinned
 * socket per account. Browsers allow only 6 HTTP/1.1 connections per host,
 * so from the sixth login on there is no socket left for an ordinary JMAP
 * POST: sends grey out and never complete, moves and loads queue for
 * minutes, all until one of the streams happens to drop. The number of
 * concurrent streams is capped well below that limit (two tabs of the app
 * share the same pool) and the remaining logins fall back to the slow state
 * poll, which borrows a socket for a moment instead of pinning it. Waiters are
 * promoted in order as holders release their slot.
 *
 * The clients of one page share one budget. Two copies of the core in one
 * page (two bundles of it) share one only when both are handed the same
 * object.
 */

/** A client in the budget: asked to open its stream when a slot frees up. */
export interface PushStreamHolder {
  promote(): void;
}

export class PushStreamBudget {
  private holders = new Set<PushStreamHolder>();
  private waiters: PushStreamHolder[] = [];
  private promotionQueued = false;

  constructor(readonly maxStreams: number) {}

  /** Takes a slot for `holder`; false when all are taken. */
  acquire(holder: PushStreamHolder): boolean {
    if (this.holders.has(holder)) return true;
    if (this.holders.size >= this.maxStreams) return false;
    this.holders.add(holder);
    this.waiters = this.waiters.filter((h) => h !== holder);
    return true;
  }

  /** Queues `holder` for the next free slot. */
  wait(holder: PushStreamHolder): void {
    if (!this.waiters.includes(holder)) this.waiters.push(holder);
  }

  /** Gives up the slot or the place in the queue of `holder`. */
  release(holder: PushStreamHolder): void {
    this.waiters = this.waiters.filter((h) => h !== holder);
    if (!this.holders.delete(holder)) return;
    // Promote on a microtask, not inline: the push effect tears down every
    // client and immediately sets them all up again (account switch), and a
    // synchronous promotion would open a stream for a waiter that is about to
    // be closed a few statements later.
    if (this.promotionQueued) return;
    this.promotionQueued = true;
    queueMicrotask(() => {
      this.promotionQueued = false;
      this.promote();
    });
  }

  holds(holder: PushStreamHolder): boolean {
    return this.holders.has(holder);
  }

  /** Streams held open now. */
  get active(): number {
    return this.holders.size;
  }

  private promote(): void {
    while (this.holders.size < this.maxStreams && this.waiters.length > 0) {
      this.waiters.shift()!.promote();
    }
  }
}

/** The budget of every client that isn't handed one. */
export const DEFAULT_PUSH_STREAM_BUDGET = new PushStreamBudget(2);
