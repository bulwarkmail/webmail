// Area k of the assistant's host APIs, host side (see README.md): the
// admin area, as far as a plugin in a mail user's browser may know of it.
//
// Bulwark's admin is a separate login with its own session, not a role of
// the mail user. A plugin whose key the administrator has to change (the
// AI service refused it) can ask whether this browser has that session
// open, and open its own page in the admin area, so the person who is the
// admin gets there in one click and everyone else is told to ask them.

import type { InstalledPlugin } from '../../plugin-types';
import type { ApiMethods } from '../api-method';
import { adminPath } from '../../admin/admin-nav';
import { apiFetch, withBasePath } from '../../browser-navigation';
import { withinRate } from '../host-api-input';
import { ADMIN_PAGE_OPENS_PER_MINUTE, ADMIN_SESSION_CHECKS_PER_MINUTE, type AreaHostFeaturesK } from './k.types';

/** The section of the plugin's admin page that holds its settings. */
const SETTINGS_SECTION = 'settings';

/** The plugin's own page in the admin area, where its settings are. */
export function adminConfigPage(plugin: InstalledPlugin): string {
  return `${withBasePath(adminPath('plugins', plugin.id))}#${SETTINGS_SECTION}`;
}

/**
 * Whether this browser has an open admin session: yes or no, never who or
 * since when. No when the server can't say.
 */
async function hasSession(plugin: InstalledPlugin): Promise<boolean> {
  if (!withinRate('admin-session', plugin.id, ADMIN_SESSION_CHECKS_PER_MINUTE)) {
    throw new Error(`admin.hasSession: at most ${ADMIN_SESSION_CHECKS_PER_MINUTE} a minute`);
  }
  try {
    const res = await apiFetch('/api/admin/session');
    if (!res.ok) return false;
    const body = await res.json() as { open?: unknown };
    return body?.open === true;
  } catch {
    return false;
  }
}

/**
 * Opens the calling plugin's page in the admin area in a new tab. The
 * address is made here from the plugin's id: whatever the plugin passes is
 * ignored, so it can't send the user to another plugin's page, another
 * admin page or another site. Without an admin session the admin area asks
 * for its sign-in, as it does for the same link typed by hand.
 */
function openConfigPage(plugin: InstalledPlugin): boolean {
  if (!withinRate('admin-page', plugin.id, ADMIN_PAGE_OPENS_PER_MINUTE)) {
    throw new Error(`admin.openConfigPage: at most ${ADMIN_PAGE_OPENS_PER_MINUTE} a minute`);
  }
  window.open(adminConfigPage(plugin), '_blank', 'noopener,noreferrer');
  return true;
}

/** This area's methods, joined into the host's method list. */
export const METHODS: ApiMethods = {
  'admin.hasSession': { permission: 'admin:config', run: (plugin) => hasSession(plugin) },
  'admin.openConfigPage': { permission: 'admin:config', run: (plugin) => openConfigPage(plugin) },
};

/** This area's flags in api.host.features, right now. */
export function features(): AreaHostFeaturesK {
  return { adminSession: true };
}
