/**
 * Runs `run` once the browser is idle, `timeout` ms from now at the latest,
 * or after `otherwise` ms where it can't tell. Returns a cancel.
 */
export function whenIdle(run: () => void, { timeout, otherwise }: { timeout?: number; otherwise: number }): () => void {
  let cancelled = false;
  const go = () => { if (!cancelled) run(); };
  if (typeof globalThis.requestIdleCallback === 'function') {
    const idle = globalThis.requestIdleCallback(go, timeout === undefined ? undefined : { timeout });
    return () => { cancelled = true; globalThis.cancelIdleCallback?.(idle); };
  }
  const timer = setTimeout(go, otherwise);
  return () => { cancelled = true; clearTimeout(timer); };
}
