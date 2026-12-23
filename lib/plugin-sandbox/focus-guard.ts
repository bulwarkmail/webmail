/**
 * Keeps the keyboard with the user. A plugin's code can focus a field in its
 * frame at any time, and what the user types next, meant for the message
 * they are writing, goes to the plugin. So when the frame says that a script
 * brought the focus into it (focus-report.ts) while a field of the app was
 * being typed in, the focus goes back to the field.
 *
 * Only on that word: how a person got into the frame can't be seen from here
 * (a screen reader, voice control and the arrows over a phone's keyboard move
 * the focus without any key or click), and nobody is ever sent back.
 *
 * What the user did to get a panel opened stays as it was too: after a click,
 * Tab, Enter, Escape or a shortcut in the app, or the focus elsewhere in it,
 * the panel's field may take the focus. Dialogs take it by themselves.
 */
import { actedWithin } from './user-actions';

/** The frame's word can come before the page here knows that the focus moved. */
export const FOCUS_SETTLE_MS = 120;
/** The runtime reports a click at most once a second (ACTED_REPORT_MS), so an earlier one may stand for this one. */
const RECENT_CLICK_MS = 1500;

/** The field of the app the user typed in last, with nothing but typing since. */
let typingIn: HTMLElement | null = null;
let watching = false;

const isField = (el: EventTarget | null): el is HTMLElement => el instanceof HTMLElement
  && (el.isContentEditable || el.getAttribute('contenteditable') === 'true' || el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !['button', 'submit', 'checkbox', 'radio', 'file', 'range', 'color'].includes(el.type)));

function onKey(event: KeyboardEvent): void {
  if (!event.isTrusted && process.env.NODE_ENV !== 'test') return;
  const movesOn = event.ctrlKey || event.metaKey || event.altKey || ['Tab', 'Enter', 'Escape'].includes(event.key) || /^F\d+$/.test(event.key);
  const field = document.activeElement;
  typingIn = !movesOn && isField(field) ? field : null;
}

/** The user is done typing in the field: a click, or the focus went elsewhere in the app. */
function onMove(event: Event): void {
  const target = event.target;
  if (event.type === 'focusin' && (target === typingIn || target instanceof HTMLIFrameElement)) return;
  typingIn = null;
}

/** A script in `frame` brought the focus into it. */
export function frameTookFocus(frame: HTMLIFrameElement, pluginId: string): void {
  const field = typingIn;
  if (!field) return;
  if (actedWithin(pluginId, RECENT_CLICK_MS) || frame.closest('[role="dialog"], [role="alertdialog"]')) {
    typingIn = null;
    return;
  }
  const giveBack = () => {
    if (typingIn !== field || document.activeElement !== frame || !field.isConnected) return false;
    field.focus({ preventScroll: true });
    return true;
  };
  if (!giveBack()) setTimeout(giveBack, FOCUS_SETTLE_MS);
}

/** Once per page, with the first plugin frame. */
export function watchFrameFocus(): void {
  if (watching || typeof window === 'undefined') return;
  watching = true;
  document.addEventListener('keydown', onKey, true);
  // A screen reader presses a button with a click alone.
  for (const type of ['pointerdown', 'click', 'focusin']) document.addEventListener(type, onMove, true);
}
