import { getPluginRegistry } from './plugin-registry';
import { listDevPlugins } from './plugin-dev';
import { isNoThirdPartyTrafficOn } from './third-party-mode';
import { pluginAllowedInMode } from '@/lib/outgoing-hosts';

/**
 * Why an installed plugin doesn't reach browsers now: the admin turned it
 * off, or it reaches outside hosts while the no-third-party mode is on.
 */
export type StoppedReason = 'admin-off' | 'outside-hosts';

/**
 * The plugins the server hands browsers (GET /api/plugins): dev plugins from
 * PLUGIN_DEV_DIR, then the enabled installed ones a dev plugin doesn't shadow,
 * without those that reach outside hosts while the no-third-party mode is on.
 * GET /api/plugins/revisions lists the same set, so a browser that sees an
 * id missing there knows /api/plugins dropped it too.
 */
export async function listedPlugins() {
  return (await pluginListing()).listed;
}

/**
 * {@link listedPlugins}, and the installed plugins left out of it with the
 * reason. Those stay on the list browsers get, as stopped: a plugin missing
 * from it counts as removed, and the browser deletes its data and its
 * connected accounts. Turning a plugin off must not destroy anything.
 */
export async function pluginListing() {
  const [pluginRegistry, devEntries] = await Promise.all([getPluginRegistry(), listDevPlugins()]);
  // Dev plugins win on id collision so a developer can shadow an installed
  // plugin without uninstalling it first.
  const devIds = new Set(devEntries.map(e => e.plugin.id));
  const installed = pluginRegistry.plugins.filter(p => !devIds.has(p.id));
  // Plugins that declare network access never reach a browser while the
  // server must stay off outside hosts (#903); the rest run as usual, and
  // so do those that reach only servers the admin entered for them.
  const noThirdParty = await isNoThirdPartyTrafficOn();
  const candidates = [
    ...devEntries.map(e => ({ ...e.plugin, dev: true })),
    ...installed.filter(p => p.enabled).map(p => ({ ...p, dev: false })),
  ];
  const listed = candidates.filter(p => !noThirdParty || pluginAllowedInMode(p));
  const listedIds = new Set(listed.map(p => p.id));
  const stopped: { id: string; name: string; version: string; type: string; reason: StoppedReason }[] = [
    ...installed.filter(p => !p.enabled).map(p => ({ id: p.id, name: p.name, version: p.version, type: p.type, reason: 'admin-off' as const })),
    ...candidates.filter(p => !listedIds.has(p.id)).map(p => ({ id: p.id, name: p.name, version: p.version, type: p.type, reason: 'outside-hosts' as const })),
  ];
  return { listed, stopped };
}
