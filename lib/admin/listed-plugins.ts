import { getPluginRegistry } from './plugin-registry';
import { listDevPlugins } from './plugin-dev';
import { isNoThirdPartyTrafficOn } from './third-party-mode';
import { pluginAllowedInMode } from '@/lib/outgoing-hosts';

/**
 * The plugins the server hands browsers (GET /api/plugins): dev plugins from
 * PLUGIN_DEV_DIR, then the enabled installed ones a dev plugin doesn't shadow,
 * without those that reach outside hosts while the no-third-party mode is on.
 * GET /api/plugins/revisions lists the same set, so a browser that sees an
 * id missing there knows /api/plugins dropped it too.
 */
export async function listedPlugins() {
  const [pluginRegistry, devEntries] = await Promise.all([getPluginRegistry(), listDevPlugins()]);
  // Dev plugins win on id collision so a developer can shadow an installed
  // plugin without uninstalling it first.
  const devIds = new Set(devEntries.map(e => e.plugin.id));
  const installedEnabled = pluginRegistry.plugins.filter(p => p.enabled && !devIds.has(p.id));
  // Plugins that declare network access never reach a browser while the
  // server must stay off outside hosts (#903); the rest run as usual, and
  // so do those that reach only servers the admin entered for them.
  const noThirdParty = await isNoThirdPartyTrafficOn();
  return [
    ...devEntries.map(e => ({ ...e.plugin, dev: true })),
    ...installedEnabled.map(p => ({ ...p, dev: false })),
  ].filter(p => !noThirdParty || pluginAllowedInMode(p));
}
