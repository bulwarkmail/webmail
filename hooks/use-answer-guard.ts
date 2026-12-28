import { useEffect, useLayoutEffect, useState, type RefObject } from 'react';
import { isOnTop } from '@/lib/on-top';

/** How long a guarded question has to be in view before a key or a press answers it. */
export const ANSWER_DELAY_MS = 500;

/** How often a waiting question looks whether it is in view. */
const LOOK_MS = 100;

const ANSWER_KEYS = new Set(['Enter', ' ', 'Escape']);

/** Whether the user can see the panel: its window shown and in use, and nothing over it. */
function inView(panel: HTMLElement): boolean {
  const doc = panel.ownerDocument;
  return doc.visibilityState === 'visible' && doc.hasFocus() && isOnTop(panel);
}

/**
 * For a question whose answer lasts and that can open while the user is busy
 * elsewhere. A key or a press counts only when it began after the question had
 * been painted in view for ANSWER_DELAY_MS, and a key held down never counts.
 * The wait starts over when the question is covered or its window loses the
 * focus. So what was meant for the page before doesn't answer it. Tab is left
 * alone, and so are the keys of a dialog in front of this one.
 *
 * `question` names the question shown (a new one waits again); null for a
 * dialog that needs no guard. Returns whether a press counts now, for a button
 * that shows it.
 */
export function useAnswerGuard(question: string | null, panelRef: RefObject<HTMLElement | null>): boolean {
  const [readyFor, setReadyFor] = useState<string | null>(null);
  // The panel as last committed: one drawn into a window of its own comes a
  // moment after its dialog (dialog-surface.tsx).
  const [panel, setPanel] = useState<HTMLElement | null>(null);
  // Every commit, not only when the ref object changes: the element does.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => { if (question !== null) setPanel(panelRef.current); });

  useEffect(() => {
    if (question === null || !panel) return;
    const doc = panel.ownerDocument;
    const view = doc.defaultView ?? window;
    // The dialog with its backdrop, where a press closes it.
    const layer = panel.closest('[data-modal-backdrop], [data-plugin-dialog-layer]') ?? panel;
    let since: number | null = null;
    let frame = 0;
    // Whether the pointer now down, or the last one, went down after the wait.
    let pressed: boolean | null = null;
    const keysDown = new Set<string>();
    const ready = () => {
      if (!inView(panel)) {
        since = null;
        view.cancelAnimationFrame(frame);
        frame = 0;
      } else if (since === null && !frame) {
        // Two frames: the question has been painted by then, also on a busy page.
        frame = view.requestAnimationFrame(() => {
          frame = view.requestAnimationFrame(() => {
            frame = 0;
            if (inView(panel)) since = Date.now();
          });
        });
      }
      const over = since !== null && Date.now() - since >= ANSWER_DELAY_MS;
      setReadyFor(over ? question : null);
      return over;
    };
    const look = () => { ready(); };
    const hold = (e: Event) => {
      const key = e.type === 'keydown' || e.type === 'keyup' ? (e as KeyboardEvent).key : null;
      if (key !== null && !ANSWER_KEYS.has(key)) return;
      // Behind another dialog, that dialog's keys and presses are its own.
      const target = e.target as Node;
      if (!(target.nodeType && layer.contains(target)) && !inView(panel)) return;
      if (key === 'Escape' && !isOnTop(panel)) return;
      const ok = ready();
      let stop = !ok;
      if (e.type === 'pointerdown') {
        pressed = ok;
        return;
      } else if (e.type === 'keydown') {
        if ((e as KeyboardEvent).repeat) stop = true;
        else if (ok) {
          keysDown.add(key!);
          pressed = null;
        } else keysDown.delete(key!);
      } else if (e.type === 'keyup') {
        // A button is pressed when Space comes up.
        if (key !== ' ') return;
        stop = !keysDown.delete(key) || stop;
      } else if (e.type === 'mousedown') {
        // A touch's mousedown comes after the finger left: its start counts.
        pressed ??= ok;
        stop ||= pressed === false;
      } else {
        // A click a pointer made (detail) needs that pointer's start as well.
        stop ||= pressed === false || ((e as MouseEvent).detail > 0 && pressed !== true);
        pressed = null;
      }
      if (!stop) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    const events = ['keydown', 'keyup', 'pointerdown', 'mousedown', 'click'] as const;
    for (const type of events) view.addEventListener(type, hold, true);
    view.addEventListener('focus', look);
    view.addEventListener('blur', look);
    doc.addEventListener('visibilitychange', look);
    // After the dialog has taken the focus.
    const first = setTimeout(look, 0);
    const timer = setInterval(look, LOOK_MS);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
      view.cancelAnimationFrame(frame);
      for (const type of events) view.removeEventListener(type, hold, true);
      view.removeEventListener('focus', look);
      view.removeEventListener('blur', look);
      doc.removeEventListener('visibilitychange', look);
    };
  }, [question, panel]);

  return question !== null && readyFor === question;
}
