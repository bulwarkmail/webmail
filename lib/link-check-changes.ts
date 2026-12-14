/**
 * Listeners for link checks (onBeforeExternalLink handlers) coming and going.
 * A message frame decides once, when it is wired, which links carry their
 * own address and which go through the open-link page; a check that
 * registers later has to reach the frames already on screen.
 */
const listeners = new Set<() => void>();

/** Called by the hook bus when a link check registers or goes away. */
export function linkChecksChanged(): void {
  listeners.forEach((listener) => listener());
}

/** Calls `listener` on every change; returns the unsubscribe. */
export function onLinkChecksChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
