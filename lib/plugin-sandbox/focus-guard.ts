/**
 * Keeps the keyboard with the user. A plugin's code can focus a field in its
 * frame at any time, and what the user types next, meant for the message
 * they are writing, goes to the plugin. So the focus goes back to the field
 * that was being typed in when it is sure that no person moved it:
 *
 * - The page here sees it by itself: the focus left within a tenth of a second
 *   of a letter typed into the field (NOBODY_MOVES_MS). A click, a tap or a key
 *   in the frame would have been reported (user-actions.ts), and whatever moves
 *   the focus without one, a screen reader, voice control or the arrows over a
 *   phone's keyboard, takes a person longer. Nothing the plugin can change in
 *   its frame has a part in this.
 * - The frame says that a script did it (focus-report.ts), whenever that is.
 *   The plugin can keep its frame from saying so.
 *
 * Otherwise the focus stays where it went: how a person got into the frame
 * can't be seen from here, and nobody is ever sent back. So a plugin that
 * hides its script and waits for a pause in the typing keeps the focus.
 *
 * What the user did to get a panel opened stays as it was too: after a click,
 * Tab, Enter, Escape or a shortcut in the app, or the focus elsewhere in it,
 * the panel's field may take the focus. Dialogs take it by themselves.
 */
import { actedWithin } from './user-actions';

/** The frame's word can come before the page here knows that the focus moved. */
export const FOCUS_SETTLE_MS = 120;
/** Nobody types a letter and is somewhere else this soon after it, nor this soon after the focus came back. */
const NOBODY_MOVES_MS = 100;
/** The runtime reports a click at most once a second (ACTED_REPORT_MS), so an earlier one may stand for this one. */
const RECENT_CLICK_MS = 1500;

/** The field of the app the user typed in last, with nothing but typing since. */
let typingIn: HTMLElement | null = null;
/** When the last letter was typed into it or the focus came back to it, on the clock of the events. */
let typedAt = -Infinity;
let watching = false;

const isField = (el: EventTarget | null): el is HTMLElement => el instanceof HTMLElement
  && (el.isContentEditable || el.getAttribute('contenteditable') === 'true' || el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !['button', 'submit', 'checkbox', 'radio', 'file', 'range', 'color'].includes(el.type)));

function onKey(event: KeyboardEvent): void {
  if (!event.isTrusted && process.env.NODE_ENV !== 'test') return;
  const movesOn = event.ctrlKey || event.metaKey || event.altKey || ['Tab', 'Enter', 'Escape'].includes(event.key) || /^F\d+$/.test(event.key);
  const field = document.activeElement;
  typingIn = !movesOn && isField(field) ? field : null;
  typedAt = event.timeStamp;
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
  if (!giveBack(field, frame)) setTimeout(giveBack, FOCUS_SETTLE_MS, field, frame);
}

function giveBack(field: HTMLElement, frame: HTMLIFrameElement): boolean {
  if (typingIn !== field || document.activeElement !== frame || !field.isConnected) return false;
  field.focus({ preventScroll: true });
  typedAt = performance.now();
  return true;
}

/** The focus left the page or a field in it: into a plugin's frame, while the user was typing a letter? */
function onLeave(event: Event): void {
  if (!typingIn || event.timeStamp - typedAt >= NOBODY_MOVES_MS) return;
  // Some browsers say where the focus went only after this event.
  setTimeout(() => {
    const frame = document.activeElement;
    if (!(frame instanceof HTMLIFrameElement) || !frame.dataset.pluginFrame) return;
    const pluginId = frame.dataset.pluginFrame;
    // Time for the frame's word that the user clicked in it.
    setTimeout(() => frameTookFocus(frame, pluginId), FOCUS_SETTLE_MS);
  }, 0);
}

/** Once per page, with the first plugin frame. */
export function watchFrameFocus(): void {
  if (watching || typeof window === 'undefined') return;
  watching = true;
  document.addEventListener('keydown', onKey, true);
  // A screen reader presses a button with a click alone.
  for (const type of ['pointerdown', 'click', 'focusin']) document.addEventListener(type, onMove, true);
  window.addEventListener('blur', onLeave);
  document.addEventListener('focusout', onLeave, true);
}
