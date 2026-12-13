/**
 * An exclusive lock manager as the browser's, for tests: one holder per name, the rest queue in
 * order; `ifAvailable` gets null while held; a `signal` that aborts takes a waiting request out of
 * the queue with an AbortError. `holdForever(name)` is another tab that took the lock and stopped
 * running.
 */
export function installFakeLocks() {
  const queues = new Map<string, Array<{ grant: () => void }>>();
  const held = new Set<string>();
  const stuck = new Set<string>();
  const requested: string[] = [];
  const release = (name: string) => {
    // Taken by a tab that stopped running: nobody gets it after the current holder.
    if (stuck.has(name)) return;
    const next = queues.get(name)?.shift();
    if (next) next.grant();
    else held.delete(name);
  };
  const manager = {
    async request(name: string, ...rest: unknown[]) {
      requested.push(name);
      const callback = rest.at(-1) as (lock: unknown) => Promise<unknown>;
      const options = (rest.length > 1 ? rest[0] : {}) as { ifAvailable?: boolean; signal?: AbortSignal };
      if (held.has(name)) {
        if (options.ifAvailable) return callback(null);
        await new Promise<void>((resolve, reject) => {
          const entry = { grant: resolve };
          const queue = queues.get(name) ?? [];
          queue.push(entry);
          queues.set(name, queue);
          options.signal?.addEventListener('abort', () => {
            const list = queues.get(name) ?? [];
            const index = list.indexOf(entry);
            if (index < 0) return;
            list.splice(index, 1);
            reject(new DOMException('The request was aborted', 'AbortError'));
          });
        });
      } else {
        held.add(name);
      }
      try {
        return await callback({ name });
      } finally {
        release(name);
      }
    },
    async query() {
      return { held: [...held].map((name) => ({ name, mode: 'exclusive' })), pending: [] };
    },
  };
  Object.defineProperty(navigator, 'locks', { configurable: true, value: manager });
  return {
    held,
    requested,
    /** Another tab took this lock and never lets go. */
    holdForever(name: string) {
      held.add(name);
      stuck.add(name);
    },
    /** That tab is gone after all. */
    letGo(name: string) {
      stuck.delete(name);
      held.delete(name);
    },
    uninstall() {
      delete (navigator as unknown as { locks?: unknown }).locks;
    },
  };
}
