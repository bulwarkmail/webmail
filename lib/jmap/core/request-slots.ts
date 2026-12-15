/**
 * Holds the client's API requests to the server's parallel-request ceiling
 * (RFC 8620 core capability `maxConcurrentRequests`). A page load fans out
 * per-account calls for folders, calendars, contacts and principals at once;
 * without a bound the surplus is refused with 400 jmap:error:limit. The rest
 * wait here, first come first served, and start as a slot frees up.
 */
export class RequestSlots {
  private running = 0;
  private readonly waiting: Array<() => void> = [];

  /** `limit` is read on every start, so a new session's value applies at once. */
  constructor(private readonly limit: () => number) {}

  async run<T>(send: () => Promise<T>): Promise<T> {
    if (this.running >= this.ceiling()) {
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    } else {
      this.running++;
    }
    try {
      return await send();
    } finally {
      const next = this.running <= this.ceiling() ? this.waiting.shift() : undefined;
      // The slot passes to the next waiter as is; otherwise it frees up.
      if (next) next();
      else this.running--;
    }
  }

  private ceiling(): number {
    const value = this.limit();
    return Number.isFinite(value) && value >= 1 ? Math.floor(value) : 1;
  }
}
