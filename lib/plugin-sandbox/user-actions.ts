// When the user last acted on a plugin: a click or a key in one of its
// frames, or a click on something the host draws for it (an action, a
// notice, a sidebar row, a search result) or one of its shortcuts.
//
// On a phone a plugin's panel and its custom dialogs cover the whole screen.
// A plugin may open one only right after the user acted on it
// (actedRecently): not on its own, say when a message arrives. On a desktop
// they open beside the mail and need nothing.
//
// A frame's word that the user acted in it is posted by the frame's runtime
// on its activity port, for trusted input only; the plugin's code never sees
// that port. The host also wants its own window's user activation, which a
// click or a key in any of its frames gives it, so a plugin can't open a
// panel while nobody touches the page.

import { pluginDeviceType, useUIStore } from '@/stores/ui-store';

/** How long after the user acted a plugin may open a full-screen panel on a phone. */
export const USER_ACTION_MS = 5000;

const lastAction = new Map<string, number>();
/** Checks waiting for a frame's word that the user acted (actedRecentlyOrSoon). */
const waiting = new Map<string, Set<() => void>>();

export function noteUserAction(pluginId: string): void {
  lastAction.set(pluginId, Date.now());
  const waiters = waiting.get(pluginId);
  if (waiters) {
    waiting.delete(pluginId);
    for (const wake of waiters) wake();
  }
}

/**
 * How long a check waits for the frame's word that the user acted. A tap in
 * a plugin's frame sends that word on the frame's activity port, and the
 * plugin's call the tap caused (ui.openDialog) comes on another channel:
 * the call can arrive first, by a few milliseconds.
 */
export const ACTION_REPORT_GRACE_MS = 400;

/**
 * actedRecently, after giving a report of the user's action that is on its
 * way a moment to arrive. Without it the first tap on a plugin's button that
 * opens a full-screen dialog on a phone was refused, and only a second tap
 * worked.
 */
export async function actedRecentlyOrSoon(pluginId: string, graceMs = ACTION_REPORT_GRACE_MS): Promise<boolean> {
  if (actedRecently(pluginId)) return true;
  await new Promise<void>((resolve) => {
    const waiters = waiting.get(pluginId) ?? new Set<() => void>();
    const wake = () => { clearTimeout(timer); waiters.delete(wake); resolve(); };
    const timer = setTimeout(wake, graceMs);
    waiters.add(wake);
    waiting.set(pluginId, waiters);
  });
  return actedRecently(pluginId);
}

/** Whether the user acted on this plugin within USER_ACTION_MS, with the page's activation still on. */
export function actedRecently(pluginId: string): boolean {
  const at = lastAction.get(pluginId);
  if (at === undefined || Date.now() - at > USER_ACTION_MS) return false;
  const activation = typeof navigator === 'undefined' ? undefined : (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation;
  return !activation || activation.isActive;
}

/** Whether the user acted on this plugin within the last `ms`. */
export function actedWithin(pluginId: string, ms: number): boolean {
  return Date.now() - (lastAction.get(pluginId) ?? -Infinity) <= ms;
}

/** Whether something of the plugin opening now would cover the whole screen (a phone). */
export function opensFullScreen(): boolean {
  return pluginDeviceType(useUIStore.getState()) === 'mobile';
}

export const USER_ACTION_REQUIRED_CODE = 'user_action_required';

/** A full-screen panel or dialog asked for on a phone with no user action on the plugin just before. */
export class UserActionRequiredError extends Error {
  readonly code = USER_ACTION_REQUIRED_CODE;
  constructor(method: string) {
    super(`${method}: on a phone this covers the whole screen, so it opens only right after the user clicked or typed in the plugin (its frame, action, notice, row or shortcut)`);
    this.name = 'UserActionRequiredError';
  }
}

/** Test helper. */
export function resetUserActions(): void {
  lastAction.clear();
  waiting.clear();
}
