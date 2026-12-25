import { createListeners } from '@/lib/listeners';

/**
 * User input inside plugin frames, for the idle timeout. Input in an iframe
 * never reaches the host window, so the session timeout guard can't see it;
 * the plugin sandbox runtime reports trusted input from its frame instead
 * (lib/plugin-sandbox/runtime.tsx), the host bridge passes it on here, and
 * the guard counts it like input in its own window.
 */

const listeners = createListeners();

/** Someone used a plugin frame just now. */
export const reportFrameActivity = listeners.notify;

/** Calls `listener` on every report; returns the unsubscribe. */
export const onFrameActivity = listeners.subscribe;
