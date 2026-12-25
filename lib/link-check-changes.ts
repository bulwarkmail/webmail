import { createListeners } from './listeners';

/**
 * Listeners for link checks (onBeforeExternalLink handlers) coming and going.
 * A message frame decides once, when it is wired, which links carry their
 * own address and which go through the open-link page; a check that
 * registers later has to reach the frames already on screen.
 */
const listeners = createListeners();

/** Called by the hook bus when a link check registers or goes away. */
export const linkChecksChanged = listeners.notify;

/** Calls `listener` on every change; returns the unsubscribe. */
export const onLinkChecksChange = listeners.subscribe;
