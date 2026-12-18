// Which plugin view covers the screen on a phone. A slot that sits beside the
// app on a larger screen (a side panel, the rail's bottom) has no room on a
// phone: there the host opens it as a full-screen view of its own, one plugin
// at a time, under the host's header that names the plugin and leads back
// (components/plugins/plugin-phone-view.tsx).
//
// The views that need what a screen shows (the open message for the reader's
// panel, the draft for the composer's) are drawn by that screen. The others
// (side-panel, app-side-panel, navigation-rail-bottom) are drawn once for the
// whole app (PluginPhoneViewHost), from the request kept here.

export const APP_PHONE_VIEW_SLOTS = ['side-panel', 'app-side-panel', 'navigation-rail-bottom'] as const;
export type AppPhoneViewSlot = typeof APP_PHONE_VIEW_SLOTS[number];

export interface PhoneViewRequest {
  slot: AppPhoneViewSlot;
  pluginId: string;
  /** Counts up with every open, so the plugin can put the focus where it belongs (`focusRequest`). */
  focusRequest: number;
}

let current: PhoneViewRequest | null = null;
let opened = 0;
const listeners = new Set<() => void>();

function changed(): void {
  for (const listener of listeners) {
    try { listener(); } catch { /* ignore */ }
  }
}

/** Open a plugin's view of `slot` over the whole screen (replacing one that was open). */
export function openPhoneView(slot: AppPhoneViewSlot, pluginId: string): void {
  opened += 1;
  current = { slot, pluginId, focusRequest: opened };
  changed();
}

/** Close the view; with `pluginId`, only when it is that plugin's. */
export function closePhoneView(pluginId?: string): void {
  if (!current || (pluginId && current.pluginId !== pluginId)) return;
  current = null;
  changed();
}

export function currentPhoneView(): PhoneViewRequest | null {
  return current;
}

export function subscribePhoneView(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Test helper. */
export function resetPhoneViews(): void {
  current = null;
  opened = 0;
  listeners.clear();
}
