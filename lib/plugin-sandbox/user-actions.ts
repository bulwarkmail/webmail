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

export function noteUserAction(pluginId: string): void {
  lastAction.set(pluginId, Date.now());
}

/** Whether the user acted on this plugin within USER_ACTION_MS, with the page's activation still on. */
export function actedRecently(pluginId: string): boolean {
  const at = lastAction.get(pluginId);
  if (at === undefined || Date.now() - at > USER_ACTION_MS) return false;
  const activation = typeof navigator === 'undefined' ? undefined : (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation;
  return !activation || activation.isActive;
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
}
