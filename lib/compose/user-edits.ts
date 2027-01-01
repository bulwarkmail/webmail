import { pluginWriteRunning } from "@/lib/plugin-sandbox/composer-registry";

// keydown too: the editor handles Enter and Backspace itself, with no input
// event. mousedown: a suggestion list picks on it and is gone before the click.
const USER_EDIT_EVENTS = ['input', 'change', 'click', 'mousedown', 'keydown', 'drop', 'paste', 'cut'] as const;

const POPUP = '[role="menu"], [role="listbox"]';

/**
 * Whether `popup`, a menu or suggestion list drawn outside the composer, is
 * one `root` opened: a menu marks its opener with `data-menu-opener` while
 * it's open, and a field names its suggestion list in `aria-controls` or
 * `aria-owns`. A popup another composer or the app opened is not. One that
 * names no opener at all still counts.
 */
function composerPopup(root: HTMLElement, popup: Element): boolean {
  if (root.querySelector('[data-menu-opener]')) return true;
  const id = popup.id;
  const names = (scope: ParentNode) => !!id
    && scope.querySelector(`[aria-controls~="${CSS.escape(id)}"], [aria-owns~="${CSS.escape(id)}"]`) !== null;
  if (names(root)) return true;
  if (popup.matches('[role="menu"]') && popup.ownerDocument.querySelector('[data-menu-opener]')) return false;
  return !names(popup.ownerDocument);
}

/**
 * Calls `onEdit` for what the user does in the composer, or in one of its
 * menus that open outside it, until the returned function is called. Not
 * for dialogs: answering one changes nothing in the message. Not for a
 * plugin's write either, which fires `input` in the field like typing, and
 * `change` once the field loses focus: typing is heard through `input`, so
 * `change` counts only where it is the one event (a select, a box, files).
 * Not for another composer's menus: in the Pro view one tab picking a
 * suggestion is no edit in another tab that is sending.
 */
export function watchUserEdits(root: HTMLElement | null, onEdit: (event: Event) => void): () => void {
  if (typeof document === 'undefined') return () => {};
  const listener = (event: Event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target || pluginWriteRunning()) return;
    if (event.type === 'change' && (target instanceof HTMLTextAreaElement
      || (target instanceof HTMLInputElement && !['checkbox', 'radio', 'file'].includes(target.type)))) return;
    if (root?.contains(target)) {
      onEdit(event);
      return;
    }
    const popup = target.closest(POPUP);
    if (popup && (!root || composerPopup(root, popup))) onEdit(event);
  };
  for (const type of USER_EDIT_EVENTS) document.addEventListener(type, listener, true);
  return () => {
    for (const type of USER_EDIT_EVENTS) document.removeEventListener(type, listener, true);
  };
}
