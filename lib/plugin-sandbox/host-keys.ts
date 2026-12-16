// Keys the host keeps in localStorage about a plugin outside the plugin's own
// `plugin:<id>:` prefix: how the user left its sidebar section and side panel.
// Uninstalling a plugin removes them (forgetHostKeysOf).

/** `<prefix><pluginId>` = "1" while the plugin's sidebar section is folded. */
export const SIDEBAR_SECTION_COLLAPSED_PREFIX = 'plugin-sidebar-section-collapsed:';
/** The id of the plugin whose side panel was open last. */
export const SIDE_PANEL_OPEN_KEY = 'plugin-side-panel-open';

export function forgetHostKeysOf(pluginId: string): void {
  try {
    localStorage.removeItem(SIDEBAR_SECTION_COLLAPSED_PREFIX + pluginId);
    if (localStorage.getItem(SIDE_PANEL_OPEN_KEY) === pluginId) localStorage.removeItem(SIDE_PANEL_OPEN_KEY);
  } catch {
    // Storage blocked: nothing was kept.
  }
}
