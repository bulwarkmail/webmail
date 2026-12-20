// The order of a message row's hover buttons (#2136). `hoverActions` holds
// the app's actions the user turned on, in their order, and where the user
// put the team mailbox buttons ('team') and each plugin button
// (`plugin:<plugin id>:<action id>`) among them. It is one of the account's
// settings like any other: synced with them, in an export, reset with them.
//
// A button without a place (every one until the user orders them, a plugin
// installed since) comes after the placed ones: the team buttons, then the
// plugins' in their own order. A place whose button isn't there (a plugin
// turned off, an account without team mailboxes) is kept for when it is
// back, and leaves no gap. Removing a plugin drops its places
// (stores/plugin-store.ts). Plugins see and set the app's actions alone.

import type { HoverAction, HoverEntry } from '@/stores/settings-state';

/** The team mailbox buttons (assign, done), placed as one. */
export const TEAM_HOVER_ENTRY = 'team' as const;

const PLUGIN_PREFIX = 'plugin:';
/** `plugin:<plugin id>:<action id>`; neither id holds a colon. */
const PLUGIN_ENTRY_RE = /^plugin:[^:\s]{1,128}:[^:\s]{1,40}$/;
/** The most entries an import or a sync brings in. */
const MAX_HOVER_ENTRIES = 100;

/**
 * The ids of ALL_HOVER_ACTIONS in stores/settings-state.ts, copied so this
 * file stays free of stores (it loads with plugins and the settings sync);
 * the type and a test check the copy.
 */
const APP_ACTIONS: ReadonlySet<string> = new Set(Object.keys({
  delete: true, star: true, markRead: true, archive: true, tag: true, spam: true,
} satisfies Record<HoverAction, true>));

export function isHoverAction(entry: unknown): entry is HoverAction {
  return typeof entry === 'string' && APP_ACTIONS.has(entry);
}

/** An app action, the team buttons or a plugin button's place. */
export function isHoverEntry(entry: unknown): entry is HoverEntry {
  return isHoverAction(entry) || entry === TEAM_HOVER_ENTRY || (typeof entry === 'string' && PLUGIN_ENTRY_RE.test(entry));
}

/** A list written by hand (policy.json) the setting takes as it is: known entries only, at most MAX_HOVER_ENTRIES. */
export function isHoverEntryList(value: readonly unknown[]): boolean {
  return value.length <= MAX_HOVER_ENTRIES && value.every(isHoverEntry);
}

/** A plugin button's entry, from its key on the surface (`<plugin id>:<action id>`). */
export function pluginHoverEntry(actionKey: string): HoverEntry {
  return `${PLUGIN_PREFIX}${actionKey}`;
}

/** The key on the surface of a plugin button's entry; null for any other entry. */
export function pluginActionKey(entry: HoverEntry): string | null {
  return entry.startsWith(PLUGIN_PREFIX) ? entry.slice(PLUGIN_PREFIX.length) : null;
}

/** An imported or synced value as entries, each once; null when it isn't a list. */
export function hoverEntriesFrom(value: unknown): HoverEntry[] | null {
  if (!Array.isArray(value)) return null;
  const entries = value.filter(isHoverEntry);
  return [...new Set(entries)].slice(0, MAX_HOVER_ENTRIES);
}

/**
 * A setting as plugins get it (app.getSettings, app.setSettings, the setting
 * hooks): the hover actions without the places of the team and plugin
 * buttons, which would tell a plugin which other plugins the user has.
 */
export function settingForPlugins(key: string, value: unknown): unknown {
  return key === 'hoverActions' && Array.isArray(value) ? value.filter(isHoverAction) : value;
}

/**
 * A plugin's value for a setting as it is kept: for the hover actions the
 * app's actions it set, with the places of the team and plugin buttons as
 * the user left them.
 */
export function settingFromPlugin(key: string, value: unknown, current: unknown): unknown {
  if (key !== 'hoverActions' || !Array.isArray(value) || !Array.isArray(current)) return value;
  return withPlacesKept(value.filter(isHoverAction), current as HoverEntry[], isHoverAction);
}

/** The entries without one plugin's buttons, for when it is removed. */
export function withoutPluginEntries(entries: readonly HoverEntry[], pluginId: string): HoverEntry[] {
  return entries.filter((entry) => !entry.startsWith(`${PLUGIN_PREFIX}${pluginId}:`));
}

/**
 * The buttons in the order they show. `available` is what this bar has
 * besides the app's actions (the team buttons, each plugin button), in
 * their default order. The stored entries come first, as placed: an app
 * action always (the bar decides per message whether it applies), anything
 * else when it is available. Then what the user hasn't placed.
 */
export function hoverBarOrder(stored: readonly HoverEntry[], available: readonly HoverEntry[]): HoverEntry[] {
  const here = new Set(available);
  const placed = new Set(stored.filter((entry) => isHoverAction(entry) || here.has(entry)));
  return [...placed, ...available.filter((entry) => !placed.has(entry))];
}

/**
 * `next` with the stored entries it doesn't cover put back: each right after
 * the entry it followed in `stored`, or first when it led. A covered entry
 * missing from `next` is gone. For a reorder on the settings page (it covers
 * what the page showed) and for a plugin setting the app's actions (it
 * covers those).
 */
export function withPlacesKept(
  next: readonly HoverEntry[],
  stored: readonly HoverEntry[],
  covers: (entry: HoverEntry) => boolean,
): HoverEntry[] {
  const result = [...new Set(next)];
  let after: HoverEntry | null = null;
  for (const entry of stored) {
    if (result.includes(entry)) {
      after = entry;
    } else if (!covers(entry)) {
      result.splice(after === null ? 0 : result.indexOf(after) + 1, 0, entry);
      after = entry;
    }
  }
  return result;
}
