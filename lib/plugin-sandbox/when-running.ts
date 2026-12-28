// A click on something the host drew from a plugin's remembered data (a
// sidebar row from the last page load) can come before the plugin has
// started: it waits for the plugin, for a while, instead of being lost.

import { get as getActive, subscribe as subscribeActive } from './registry';
import { waitUntil } from '../wait-until';

/** How long a click waits for its plugin to start. */
export const CLICK_WAIT_MS = 15_000;

/** Resolves true once the plugin runs (at once if it does), false after `ms`. */
export function whenPluginRunning(pluginId: string, ms = CLICK_WAIT_MS): Promise<boolean> {
  return waitUntil(subscribeActive, () => !!getActive(pluginId), ms);
}
