/**
 * Keeps the keyboard with the user. A plugin's code can focus a field in its
 * frame at any time, and what the user types next, meant for the message
 * they are writing, goes to the plugin. So when the focus leaves a field of
 * the app that was being typed in and turns up in a plugin's frame, and the
 * user neither clicked in that frame nor pressed a key that moves on, it goes
 * back to the field.
 *
 * Everything the user does to get into a frame stays as it was: a click or a
 * tap in it, Tab, and a click, Enter, Escape or shortcut in the app that
 * opens a panel whose field then takes the focus. Dialogs take the focus by
 * themselves.
 */
import { actedWithin } from './user-actions';

/** Time for the frame's own word about a click in it, which follows the focus by a few milliseconds. */
export const FOCUS_CLAIM_MS = 120;
/** The runtime reports a click at most once a second (ACTED_REPORT_MS), so an earlier one may stand for this one. */
const RECENT_CLICK_MS = 1500;

/** The field of the app the user typed in last, with nothing but typing since. */
let typingIn: HTMLElement | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let watching = false;

const isField = (el: EventTarget | null): el is HTMLElement => el instanceof HTMLElement
  && (el.isContentEditable || el.getAttribute('contenteditable') === 'true' || el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !['button', 'submit', 'checkbox', 'radio', 'file', 'range', 'color'].includes(el.type)));

function onKey(event: KeyboardEvent): void {
  if (!event.isTrusted && process.env.NODE_ENV !== 'test') return;
  const movesOn = event.ctrlKey || event.metaKey || event.altKey || ['Tab', 'Enter', 'Escape'].includes(event.key) || /^F\d+$/.test(event.key);
  const field = document.activeElement;
  typingIn = !movesOn && isField(field) ? field : null;
}

function check(): void {
  const field = typingIn;
  const frame = document.activeElement;
  if (!field || !(frame instanceof HTMLIFrameElement) || !frame.dataset.pluginFrame || timer) return;
  const pluginId = frame.dataset.pluginFrame;
  timer = setTimeout(() => {
    timer = null;
    if (typingIn !== field || document.activeElement !== frame || !field.isConnected) return;
    if (actedWithin(pluginId, RECENT_CLICK_MS) || frame.closest('[role="dialog"], [role="alertdialog"]')) {
      typingIn = null;
      return;
    }
    field.focus({ preventScroll: true });
  }, FOCUS_CLAIM_MS);
}

/** Once per page, with the first plugin frame. */
export function watchFrameFocus(): void {
  if (watching || typeof window === 'undefined') return;
  watching = true;
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('pointerdown', () => { typingIn = null; }, true);
  // The focus moving into a frame takes it from the window; some browsers only say it left the field.
  window.addEventListener('blur', check);
  document.addEventListener('focusout', () => setTimeout(check, 0), true);
}
