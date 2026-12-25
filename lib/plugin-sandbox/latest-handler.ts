/**
 * The pages on screen that can answer a request, the latest mounted last: it
 * takes the request.
 */
export function latestHandler<T>() {
  let handlers: T[] = [];
  return {
    /** Adds a page's handler; returns what takes it away again. */
    add(handler: T): () => void {
      handlers = [...handlers, handler];
      return () => { handlers = handlers.filter((other) => other !== handler); };
    },
    current: (): T | undefined => handlers.at(-1),
    clear(): void { handlers = []; },
  };
}
