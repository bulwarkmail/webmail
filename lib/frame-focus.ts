/** How soon a click into a frame is noticed where the browser says nothing of it. */
const LOOK_MS = 300;

const frameInFocus = () => (document.activeElement instanceof HTMLIFrameElement ? document.activeElement : null);

/**
 * Calls `listener` with a frame of this page as the focus goes into it. Its own document
 * gets the click, so the page sees only the focus: Chromium takes it from the window, with
 * a blur, and Firefox fires no event for a frame of another site at all.
 */
export function onFrameFocus(listener: (frame: HTMLIFrameElement) => void): () => void {
  let last = frameInFocus();
  let check: ReturnType<typeof setTimeout> | undefined;
  const look = (again: boolean) => {
    const frame = frameInFocus();
    const entered = frame && (again || frame !== last);
    last = frame;
    if (entered) listener(frame);
  };
  const onBlur = () => { check = setTimeout(() => look(true), 0); };
  window.addEventListener('blur', onBlur);
  const timer = setInterval(() => look(false), LOOK_MS);
  return () => {
    clearTimeout(check);
    clearInterval(timer);
    window.removeEventListener('blur', onBlur);
  };
}
