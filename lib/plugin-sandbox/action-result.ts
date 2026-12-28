// A click on a host-drawn button whose plugin may answer with something for
// the host to apply (an event form's meeting link). Goes to the plugin's
// background as onAction, like any action click (loader.ts), but hands the
// answer back. The context is cut to what the surface's catalogue entry lets
// this plugin see; the answer is untrusted data the caller checks.

import type { SlotName } from '../plugin-types';
import { pluginErrorTracker } from '../plugin-hook-bus';
import { callError, get as getActive } from './registry';
import { slotPropsFor } from './permissions';
import { whenPluginRunning } from './when-running';

/** How long the host waits for an answer; the button stays busy until then. */
export const ACTION_RESULT_TIMEOUT_MS = 30_000;

export async function runPluginActionForResult(pluginId: string, surface: string, actionId: string, context: Record<string, unknown>): Promise<unknown> {
  if (!(await whenPluginRunning(pluginId))) return undefined;
  const entry = getActive(pluginId);
  if (!entry) return undefined;
  const visible = slotPropsFor(entry.plugin, surface as SlotName, context);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      entry.background.invokeHook('onAction', [{ surface, actionId, context: visible }]),
      new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), ACTION_RESULT_TIMEOUT_MS); }),
    ]);
  } catch (err) {
    pluginErrorTracker.record(pluginId, callError(pluginId, entry.background, err));
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}
