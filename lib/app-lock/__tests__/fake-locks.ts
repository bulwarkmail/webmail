/**
 * A lock manager as the browser's, for tests: one holder per name, or several in `shared` mode, the
 * rest queue in order; `ifAvailable` gets null while held; a `signal` that aborts takes a waiting
 * request out of the queue with an AbortError. `holdForever(name)` is another tab that took the lock
 * and stopped running.
 */
export function installFakeLocks() {
  const queues = new Map<string, Array<{ grant: () => void; shared: boolean }>>();
  const held = new Set<string>();
  /** How many hold a name in shared mode. */
  const sharing = new Map<string, number>();
  const stuck = new Set<string>();
  const requested: string[] = [];
  const release = (name: string) => {
    // Taken by a tab that stopped running: nobody gets it after the current holder.
    if (stuck.has(name)) return;
    const others = (sharing.get(name) ?? 1) - 1;
    sharing.delete(name);
    if (others > 0) {
      sharing.set(name, others);
      return;
    }
    const queue = queues.get(name) ?? [];
    const alone = queue.findIndex((entry) => !entry.shared);
    const next = queue.splice(0, alone < 0 ? queue.length : Math.max(alone, 1));
    if (next[0]?.shared) sharing.set(name, next.length);
    if (next.length) next.forEach((entry) => entry.grant());
    else held.delete(name);
  };
  const manager = {
    async request(name: string, ...rest: unknown[]) {
      requested.push(name);
      const callback = rest.at(-1) as (lock: unknown) => Promise<unknown>;
      const options = (rest.length > 1 ? rest[0] : {}) as { ifAvailable?: boolean; mode?: string; signal?: AbortSignal };
      const shared = options.mode === 'shared';
      if (shared && sharing.has(name) && !queues.get(name)?.length) {
        sharing.set(name, sharing.get(name)! + 1);
      } else if (held.has(name)) {
        if (options.ifAvailable) return callback(null);
        await new Promise<void>((resolve, reject) => {
          const entry = { grant: resolve, shared };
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
        if (shared) sharing.set(name, 1);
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
