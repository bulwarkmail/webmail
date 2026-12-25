/** Who hears about a module's changes. A listener that fails doesn't keep the others from hearing. */
export function listenerSet<A extends unknown[] = []>() {
  const listeners = new Set<(...args: A) => void>();
  return {
    subscribe(listener: (...args: A) => void): () => void {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    notify(...args: A): void {
      for (const l of listeners) {
        try { l(...args); } catch { /* ignore */ }
      }
    },
    clear(): void { listeners.clear(); },
  };
}
