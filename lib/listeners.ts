/**
 * Who hears about a module's changes. A listener that fails is reported and
 * doesn't keep the others from hearing; one may subscribe or unsubscribe from
 * inside its call.
 */
export function createListeners<A extends unknown[] = []>() {
  const listeners = new Set<(...args: A) => void>();
  return {
    subscribe(listener: (...args: A) => void): () => void {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    notify(...args: A): void {
      for (const listener of [...listeners]) {
        try {
          listener(...args);
        } catch (error) {
          if (typeof reportError === 'function') reportError(error);
          else console.error(error);
        }
      }
    },
    clear(): void { listeners.clear(); },
  };
}
