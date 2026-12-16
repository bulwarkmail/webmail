// Bridge between Combobox in `@plugin-host/ui` and the sandbox runtime.
// When running inside a host-framed sandbox iframe, Combobox delegates its
// floating dropdown rendering to the host so the dropdown menu floats
// outside the popup modal boundary without causing the popup to scroll.

import type {
  FloatingDropdownOpenMsg,
  FloatingDropdownUpdateMsg,
  FloatingDropdownOption,
  FloatingDropdownRect,
  FloatingMenuItem,
  FloatingMenuOpenMsg,
} from '../protocol';

export type { FloatingDropdownOption, FloatingDropdownRect, FloatingMenuItem };

export type FloatingDropdownHostEvent =
  | { type: 'select'; option: FloatingDropdownOption }
  | { type: 'highlight'; index: number }
  | { type: 'dismiss' };

type DropdownListener = (event: FloatingDropdownHostEvent) => void;

let hostSender: ((msg: any) => void) | null = null;
let hostAvailableCheck: (() => boolean) | null = null;
const listeners = new Map<string, Set<DropdownListener>>();

export function initFloatingDropdownBridge(
  sender: (msg: any) => void,
  isAvailable: () => boolean,
): void {
  hostSender = sender;
  hostAvailableCheck = isAvailable;
}

export function isFloatingDropdownSupported(): boolean {
  return hostAvailableCheck ? hostAvailableCheck() : false;
}

export function openFloatingDropdown(spec: Omit<FloatingDropdownOpenMsg, 'type'>): void {
  hostSender?.({ type: 'floating-dropdown-open', ...spec });
}

export function updateFloatingDropdown(spec: Omit<FloatingDropdownUpdateMsg, 'type'>): void {
  hostSender?.({ type: 'floating-dropdown-update', ...spec });
}

export function closeFloatingDropdown(id: string): void {
  hostSender?.({ type: 'floating-dropdown-close', id });
}

export function registerFloatingDropdownListener(
  id: string,
  listener: DropdownListener,
): () => void {
  let set = listeners.get(id);
  if (!set) {
    set = new Set();
    listeners.set(id, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
    if (set && set.size === 0) {
      listeners.delete(id);
    }
  };
}

export function dispatchFloatingDropdownEvent(
  id: string,
  event: FloatingDropdownHostEvent,
): void {
  const set = listeners.get(id);
  if (set) {
    for (const listener of set) {
      try {
        listener(event);
      } catch (err) {
        console.error('[floating-dropdown] listener error', err);
      }
    }
  }
}

// ─── Menu ─────────────────────────────────────────────────────
// The kit's Menu asks the host to draw its list the same way: outside the
// frame, so the frame's edge never clips it, and as a sheet on a phone. The
// host answers with the id of the item picked, or that the menu closed.

export type FloatingMenuHostEvent = { type: 'select'; itemId: string } | { type: 'dismiss' };

const menuListeners = new Map<string, (event: FloatingMenuHostEvent) => void>();

export function openFloatingMenu(spec: Omit<FloatingMenuOpenMsg, 'type'>, listener: (event: FloatingMenuHostEvent) => void): () => void {
  menuListeners.set(spec.id, listener);
  hostSender?.({ type: 'floating-menu-open', ...spec });
  return () => {
    if (menuListeners.get(spec.id) === listener) menuListeners.delete(spec.id);
  };
}

export function closeFloatingMenu(id: string): void {
  menuListeners.delete(id);
  hostSender?.({ type: 'floating-menu-close', id });
}

export function dispatchFloatingMenuEvent(id: string, event: FloatingMenuHostEvent): void {
  const listener = menuListeners.get(id);
  if (!listener) return;
  try {
    listener(event);
  } catch (err) {
    console.error('[floating-menu] listener error', err);
  }
}

// ─── Links ────────────────────────────────────────────────────
// A frame can't open a tab (its sandbox has no allow-popups). The kit's Link
// and Markdown hand the address to the runtime, which asks the host
// (api.ui.openExternalUrl: http and https only, the user's link checks).

let linkOpener: ((url: string) => void) | null = null;

export function initKitLinkOpener(open: ((url: string) => void) | null): void {
  linkOpener = open;
}

export function openKitLink(url: string): void {
  linkOpener?.(url);
}
