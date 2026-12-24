/**
 * An HTML message renders in a frame, and a key pressed after a click into it
 * goes to the frame's own window: j, k, e, # and the rest stopped working
 * until the user clicked back into the list. This hands those keys on to the
 * page as a copy of the key press, sent from the frame element, so the app's
 * shortcut handlers (hooks/use-keyboard-shortcuts, hooks/use-undo-shortcut)
 * take it with their usual checks: an open menu or dialog, single-key
 * shortcuts turned off. Escape puts the focus back on the message's row in
 * the list, as Escape in a dialog gives the focus back.
 *
 * Left to the frame: anything typed into a form in the mail, keys with Ctrl,
 * Alt or ⌘ (copy, select all), and the keys that scroll the body or move
 * through its links (arrows, Space, Tab, Enter, Page Up and Down). Thunderbird's
 * keys with Ctrl or ⌘, its function keys and Space go to the app as well.
 */

import { focusTemporarily } from "@/lib/keyboard";
import { findMailKey } from "@/lib/keyboard-shortcuts/key-table";
import { useSettingsStore } from "@/stores/settings-store";

/** Keys that aren't one character but are mail shortcuts. */
const NAMED_KEYS = new Set(["Delete", "Backspace", "Escape"]);

const EDITABLE =
  'input, textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]';

/**
 * Whether a key press in the frame came from a place that takes text. By tag
 * and attribute: the frame's elements belong to another window, so
 * `instanceof HTMLElement` (lib/keyboard) is false for all of them.
 */
function typedInFrame(event: KeyboardEvent, doc: Document): boolean {
  if (doc.designMode === "on") return true;
  const target = event.target as Node | null;
  const el = target && target.nodeType === 1 ? (target as Element) : target?.parentElement ?? null;
  if (!el) return false;
  if (el.closest(EDITABLE)) return true;
  return (el as HTMLElement).isContentEditable === true;
}

const LINK = "a[href], button, summary, [role=\"button\"], [role=\"link\"]";

function isThunderbirdKey(event: KeyboardEvent): boolean {
  if (/^Arrow|^Enter$/.test(event.key)) return false;
  if (event.key === " " && (event.target as Element | null)?.closest?.(LINK)) return false;
  // Refresh, find, the panes and the tabs by number have listeners of their own.
  return /^F[5689]$/.test(event.key) || ((event.ctrlKey || event.metaKey) && !event.altKey && /^[fg1-9]$/i.test(event.key))
    || findMailKey(event, "thunderbird") !== null;
}

/** Whether this key press in the frame belongs to the app. */
export function isFrameKeyForApp(event: KeyboardEvent, doc: Document): boolean {
  if (event.defaultPrevented || event.isComposing) return false;
  if (useSettingsStore.getState().keySet === "thunderbird" && isThunderbirdKey(event)) return !typedInFrame(event, doc);
  if (event.ctrlKey || event.metaKey || event.altKey) return false;
  if (event.key === " " || (event.key.length !== 1 && !NAMED_KEYS.has(event.key))) return false;
  return !typedInFrame(event, doc);
}

/**
 * The open message's row in the message list, or the list itself when no row
 * is open. Null where there is no list (a message window).
 */
function listFocusTarget(frame: HTMLIFrameElement): HTMLElement | null {
  // With tabs each folder has a list of its own, and a message's tab has none.
  const tab = frame.closest("[data-pro-tab-body]");
  const list = tab ? tab.querySelector<HTMLElement>('[data-tour="email-list"]') : frame.ownerDocument.getElementById("message-list");
  if (!list) return null;
  return (
    list.querySelector<HTMLElement>('[role="row"][aria-current="true"]') ??
    list.querySelector<HTMLElement>('[role="row"][tabindex="0"]') ??
    list
  );
}

/**
 * Hands the app's keys from a message frame's document to the page. Returns a
 * function that stops it; a frame whose document is replaced stops by itself.
 */
export function forwardFrameKeys(doc: Document, frame: HTMLIFrameElement): () => void {
  const onKeyDown = (event: KeyboardEvent) => {
    if (!isFrameKeyForApp(event, doc)) return;
    if (event.key === "Escape") {
      const target = listFocusTarget(frame);
      if (target) {
        event.preventDefault();
        focusTemporarily(target, { preventScroll: true });
        return;
      }
    }
    const copy = new KeyboardEvent("keydown", {
      key: event.key,
      code: event.code,
      shiftKey: event.shiftKey,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      altKey: event.altKey,
      modifierAltGraph: event.getModifierState("AltGraph"),
      repeat: event.repeat,
      bubbles: true,
      cancelable: true,
      composed: true,
    });
    frame.dispatchEvent(copy);
    // A shortcut ran: the frame doesn't act on the key as well.
    if (copy.defaultPrevented) event.preventDefault();
  };
  doc.addEventListener("keydown", onKeyDown);
  return () => doc.removeEventListener("keydown", onKeyDown);
}
