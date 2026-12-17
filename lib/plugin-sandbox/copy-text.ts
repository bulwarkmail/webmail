// A plugin putting text on the clipboard (api.ui.copyText): a Copy button in
// its frame or a click on one of its actions. A sandboxed frame has no
// clipboard of its own, so the host writes it and says so with the app's
// "Copied" toast. Only right after the user clicked or typed in this plugin
// (its frame, action, notice, row or shortcut: user-actions.ts). The page's
// own activation isn't enough: any click or key anywhere in the app sets it,
// Ctrl+C on a message too, and the plugin would replace what the user just
// copied.

import type { InstalledPlugin } from '../plugin-types';
import { useLocaleStore } from '@/stores/locale-store';
import { toast } from '@/stores/toast-store';
import { getByPath } from '../settings-search';
import { detectBrowserLocale } from '@/i18n/detect-locale';
import { messagesFor } from './host-api-app';
import { withinRate } from './host-api-input';
import { actedRecentlyOrSoon } from './user-actions';

const METHOD = 'ui.copyText';
/** The most text one copy takes. */
export const MAX_COPY_LENGTH = 100_000;
/** At most this many copies a minute. */
export const COPIES_PER_MINUTE = 20;

async function message(key: 'copied' | 'copy_failed'): Promise<string> {
  const messages = await messagesFor(useLocaleStore.getState().locale || detectBrowserLocale('en'));
  const value = getByPath(messages, `plugin_data_surfaces.${key}`);
  return typeof value === 'string' ? value : key === 'copied' ? 'Copied' : 'Could not copy';
}

/**
 * Copies the text and shows the toast: true when it is on the clipboard,
 * false when the browser refused (a toast says so too). Throws, so the
 * plugin hears it, for a call without a user action, text that isn't a
 * string or is too long, or too many calls.
 */
export async function doCopyText(plugin: InstalledPlugin, text: unknown): Promise<boolean> {
  if (typeof text !== 'string' || text.length === 0 || text.length > MAX_COPY_LENGTH) {
    throw new Error(`${METHOD}: text must be a string of 1-${MAX_COPY_LENGTH} characters`);
  }
  // Refused calls count too: a plugin that tries in a loop, waiting for the
  // user to act, uses up its copies.
  if (!withinRate('copy-text', plugin.id, COPIES_PER_MINUTE)) {
    throw new Error(`${METHOD}: at most ${COPIES_PER_MINUTE} a minute`);
  }
  if (!(await actedRecentlyOrSoon(plugin.id))) {
    throw new Error(`${METHOD}: only right after the user clicks or types in the plugin (its frame, action, notice, row or shortcut)`);
  }
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    toast.error(await message('copy_failed'));
    return false;
  }
  toast.success(await message('copied'));
  return true;
}
