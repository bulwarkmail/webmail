/**
 * Escape pressed in a slot frame and left alone by the plugin, for the host:
 * keys in a frame never reach the page around it. A dropdown in the frame that
 * closes on Escape prevents the default, and a plugin's own window listener
 * may do so after this one (it is added from an effect, later than this), so
 * the decision waits until the event has been through all of them.
 */
export function frameEscapeListener(send: () => void) {
  return (event: Pick<KeyboardEvent, 'key' | 'isTrusted' | 'defaultPrevented'>): void => {
    if (event.key !== 'Escape' || !event.isTrusted) return;
    setTimeout(() => {
      if (!event.defaultPrevented) send();
    }, 0);
  };
}

/**
 * Fired on the iframe element of a slot frame outside a dialog when Escape
 * was pressed in it and left alone (bubbles, cancelable). A panel the frame
 * is in closes on it (components/plugins/use-frame-escape.ts).
 */
export const FRAME_ESCAPE_EVENT = 'plugin-frame-escape';
