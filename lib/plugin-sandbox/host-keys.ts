// Keys the host keeps in localStorage about a plugin outside the plugin's own
// `plugin:<id>:` prefix: how the user left its sidebar section and side panel.
// Uninstalling a plugin removes them (forgetHostKeysOf), and the host's own
// records under the prefix (`plugin:<id>:!<name>:@<account>:`).

/** `<prefix><pluginId>` = "1" while the plugin's sidebar section is folded. */
export const SIDEBAR_SECTION_COLLAPSED_PREFIX = 'plugin-sidebar-section-collapsed:';
/** The id of the plugin whose side panel was open last. */
export const SIDE_PANEL_OPEN_KEY = 'plugin-side-panel-open';
/** `<prefix><pluginId>`: the slots the plugin offered last time (loader.ts). */
export const SLOT_OFFERS_PREFIX = 'plugin-slot-offers:';
/** `<prefix><pluginId>`: the sidebar section the plugin gave last time, as data (sidebar-sections.ts). */
export const SIDEBAR_ROWS_PREFIX = 'plugin-sidebar-rows:';
/** `<prefix><pluginId>`: the keyword badges the plugin declared last time (keyword-badges.ts). */
export const KEYWORD_BADGES_PREFIX = 'plugin-keyword-badges:';
/** `<prefix><pluginId>`: the slots the plugin narrowed its offers to (slot-narrowing.ts). */
export const SLOT_NARROWING_PREFIX = 'plugin-slot-narrowing:';
/** `<prefix><pluginId>`: the actions the plugin set last time, per surface (actions.ts). */
export const ACTIONS_PREFIX = 'plugin-actions:';
/** `<prefix><accountId>`: the sender pictures plugins resolved, with the plugins that did (avatar-resolve.ts). */
export const AVATARS_PREFIX = 'plugin-avatars:';

/**
 * Every localStorage key of the plugin system but the installed list
 * (`plugin-storage`, which its store writes): the prefixes above, api.storage
 * and the host's records (`plugin:`), plugin sync (`plugin-sync:@`), the
 * remembered pages, hooks, offers, heights and answers, the sidebar's
 * calendar colours, and the panels' layout.
 */
const PLUGIN_SYSTEM_PREFIXES = ['plugin-', 'plugin:'];
const PLUGIN_SYSTEM_KEYS = [
  'bulwark:sieve-removed-plugins',
  'server-managed-plugin-ids',
  'pluginSidePanelWidth',
  'appSidePanelCollapsed',
  'appSidePanelWidth',
];
const PLUGIN_LIST_KEY = 'plugin-storage';

/** Remove every key of the plugin system (a wipe of the whole device). */
export function forgetAllPluginHostKeys(): void {
  try {
    const doomed = [...PLUGIN_SYSTEM_KEYS];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key !== PLUGIN_LIST_KEY && PLUGIN_SYSTEM_PREFIXES.some((prefix) => key.startsWith(prefix))) doomed.push(key);
    }
    for (const key of doomed) localStorage.removeItem(key);
  } catch {
    // Storage blocked: nothing was kept.
  }
}

/** Remove the remembered sender pictures a plugin helped resolve, in every account. */
function forgetAvatarsOf(pluginId: string): void {
  const keys: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key?.startsWith(AVATARS_PREFIX)) keys.push(key);
  }
  for (const key of keys) {
    try {
      const rec = JSON.parse(localStorage.getItem(key) ?? 'null') as { resolvers?: unknown } | null;
      if (!rec || !Array.isArray(rec.resolvers) || rec.resolvers.includes(pluginId)) localStorage.removeItem(key);
    } catch {
      localStorage.removeItem(key);
    }
  }
}

export function forgetHostKeysOf(pluginId: string): void {
  try {
    localStorage.removeItem(SIDEBAR_SECTION_COLLAPSED_PREFIX + pluginId);
    // Also when the plugin runtime never loaded on this page (a removal the
    // start-up sync finds): the loader's own forgetSlotOffers isn't there.
    localStorage.removeItem(SLOT_OFFERS_PREFIX + pluginId);
    localStorage.removeItem(SIDEBAR_ROWS_PREFIX + pluginId);
    localStorage.removeItem(KEYWORD_BADGES_PREFIX + pluginId);
    localStorage.removeItem(SLOT_NARROWING_PREFIX + pluginId);
    localStorage.removeItem(ACTIONS_PREFIX + pluginId);
    // The plugin's translations (plugin-locales.ts).
    localStorage.removeItem('plugin-locales:' + pluginId);
    forgetAvatarsOf(pluginId);
    if (localStorage.getItem(SIDE_PANEL_OPEN_KEY) === pluginId) localStorage.removeItem(SIDE_PANEL_OPEN_KEY);
    // The host's records kept per account (account-records.ts, storage-scope.ts hostOnlyPluginKey).
    const hostOnly = `plugin:${pluginId}:!`;
    const doomed: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(hostOnly)) doomed.push(key);
    }
    for (const key of doomed) localStorage.removeItem(key);
  } catch {
    // Storage blocked: nothing was kept.
  }
}
