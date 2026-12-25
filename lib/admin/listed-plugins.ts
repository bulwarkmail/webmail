import { getPluginRegistry } from './plugin-registry';
import { listDevPlugins } from './plugin-dev';
import { isNoThirdPartyTrafficOn } from './third-party-mode';
import { pluginAllowedInMode } from '@/lib/outgoing-hosts';
import { configManager } from './config-manager';
import { resolvePolicy, scopesVisibleTo } from './policy-scopes';
import { SMIME_PLUGIN_ID } from '@/lib/plugin-types';

/** Who asks for the list: signedInIdentity (lib/auth/instance-details.ts), called only when it matters. */
type Asker = () => Promise<{ admin: true } | { admin: false; addresses: string[] } | null>;

/**
 * Whether the policy's S/MIME switch lets the S/MIME plugin run for the
 * asker. A scope may set the switch for some users only: one that turns it
 * on counts for whoever might be in it, since the server knows the asker's
 * addresses but not their groups.
 */
async function smimeAllowed(asker?: Asker): Promise<boolean> {
  const policy = configManager.getPolicy();
  const everyone = policy.features?.smimeEnabled !== false;
  const scopes = (policy.scopes ?? []).filter((scope) => typeof scope.policy.features?.smimeEnabled === 'boolean');
  if (scopes.length === 0) return everyone;
  const turnsOn = (list: typeof scopes) => list.some((scope) => scope.policy.features?.smimeEnabled);
  const who = asker ? await asker() : null;
  if (!who || who.admin || who.addresses.length === 0) return everyone || turnsOn(scopes);
  return turnsOn(scopesVisibleTo(scopes, who.addresses).filter((scope) => scope.match.groups?.length))
    || who.addresses.some((email) => resolvePolicy(policy, { email, groups: [] }).policy.features.smimeEnabled);
}

/**
 * Why an installed plugin doesn't reach browsers now: the admin turned it
 * off (the plugin, or S/MIME in the policy), or it reaches outside hosts while the no-third-party mode is on.
 */
export type StoppedReason = 'admin-off' | 'outside-hosts';

/**
 * The plugins the server hands browsers (GET /api/plugins): dev plugins from
 * PLUGIN_DEV_DIR, then the enabled installed ones a dev plugin doesn't shadow,
 * without those that reach outside hosts while the no-third-party mode is on.
 * GET /api/plugins/revisions lists the same set, so a browser that sees an
 * id missing there knows /api/plugins dropped it too.
 */
export async function listedPlugins(asker?: Asker) {
  return (await pluginListing(asker)).listed;
}

/**
 * {@link listedPlugins}, and the installed plugins left out of it with the
 * reason. Those stay on the list browsers get, as stopped: a plugin missing
 * from it counts as removed, and the browser deletes its data and its
 * connected accounts. Turning a plugin off must not destroy anything.
 */
export async function pluginListing(asker?: Asker) {
  const [pluginRegistry, devEntries] = await Promise.all([getPluginRegistry(), listDevPlugins()]);
  // Dev plugins win on id collision so a developer can shadow an installed
  // plugin without uninstalling it first.
  const devIds = new Set(devEntries.map(e => e.plugin.id));
  const installed = pluginRegistry.plugins.filter(p => !devIds.has(p.id));
  // Plugins that declare network access never reach a browser while the
  // server must stay off outside hosts (#903); the rest run as usual, and
  // so do those that reach only servers the admin entered for them.
  const noThirdParty = await isNoThirdPartyTrafficOn();
  const smimeOff = [...devEntries.map(e => e.plugin), ...installed].some(p => p.id === SMIME_PLUGIN_ID) && !(await smimeAllowed(asker));
  const adminOff = (p: { id: string }) => smimeOff && p.id === SMIME_PLUGIN_ID;
  const candidates = [
    ...devEntries.map(e => ({ ...e.plugin, dev: true })),
    ...installed.filter(p => p.enabled).map(p => ({ ...p, dev: false })),
  ];
  const listed = candidates.filter(p => !adminOff(p) && (!noThirdParty || pluginAllowedInMode(p)));
  const listedIds = new Set(listed.map(p => p.id));
  const stopped: { id: string; name: string; version: string; type: string; reason: StoppedReason }[] = [
    ...installed.filter(p => !p.enabled).map(p => ({ id: p.id, name: p.name, version: p.version, type: p.type, reason: 'admin-off' as const })),
    ...candidates.filter(p => !listedIds.has(p.id)).map(p => ({ id: p.id, name: p.name, version: p.version, type: p.type, reason: adminOff(p) ? 'admin-off' as const : 'outside-hosts' as const })),
  ];
  return { listed, stopped };
}
