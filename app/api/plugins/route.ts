import { NextRequest, NextResponse } from 'next/server';
import { canSeeInstanceDetails, signedInIdentity } from '@/lib/auth/instance-details';
import { getThemeRegistry } from '@/lib/admin/plugin-registry';
import { pluginListing } from '@/lib/admin/listed-plugins';
import { configManager } from '@/lib/admin/config-manager';
import { storeUnavailableResponse } from '@/lib/admin/store-unavailable-response';
import { pluginRefusedByDevicePolicy } from '@/lib/desktop/server-policy';
import { internalServerError } from '@/lib/api/responses';
import { noStore } from '@/lib/api/no-store';

/**
 * GET /api/plugins - Public endpoint for clients to discover server-managed plugins & themes
 *
 * Returns all enabled plugins and themes so the client can sync them to IndexedDB,
 * and, by id and name only, the installed plugins that are stopped now.
 * No admin auth required - this is how regular users receive plugins/themes -
 * but a session is: the list names the plugins and the hosts they may reach,
 * and the client only syncs after signing in.
 */
export const GET = noStore(async function GET(request: NextRequest) {
  if (!(await canSeeInstanceDetails(request))) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }
  try {
    await configManager.ensureLoaded();
    const policy = configManager.getPolicy();
    const policyForceEnabledIds = new Set(policy.forceEnabledPlugins || []);

    const [{ listed, stopped }, themeRegistry] = await Promise.all([pluginListing(() => signedInIdentity(request)), getThemeRegistry()]);

    const plugins: Record<string, unknown>[] = listed.map(p => ({
      id: p.id,
      name: p.name,
      version: p.version,
      author: p.author,
      description: p.description,
      type: p.type,
      // Requested execution tier; clients gate the same-origin privileged
      // sandbox on this (plus signature + approval + consent).
      tier: p.tier,
      permissions: p.permissions,
      entrypoint: p.entrypoint,
      // Policy is the canonical source for force-enable. The per-plugin field
      // can drift for dev plugins (manifest always loads forceEnabled:false)
      // and during pending policy saves; OR'ing here unifies the signal so
      // the client's auto-enable path triggers consistently.
      forceEnabled: p.forceEnabled || policyForceEnabledIds.has(p.id),
      // What a user who hasn't chosen gets: on unless the admin picked
      // "Off until users turn it on".
      defaultOn: !('defaultOff' in p && p.defaultOff === true),
      // Content hash + updatedAt let clients detect re-uploads even when
      // the manifest version is unchanged.
      bundleHash: p.bundleHash,
      updatedAt: p.updatedAt,
      // Marks plugins loaded from PLUGIN_DEV_DIR. Surface in UI as a badge.
      dev: p.dev,
      // The device's OS policy refuses this plugin. It stays on the list: a plugin
      // missing from the list counts as removed by the admin, and the client then
      // deletes its bundle, its data and its connected accounts. Tightening a policy
      // must not destroy anything, and loosening it again brings all of it back.
      // A registry entry of the wrong shape (getPluginRegistry) is refused the same way.
      ...(pluginRefusedByDevicePolicy(p.id) || p.damaged ? { refused: true } : {}),
      // Surface so clients can enforce api.http.fetch origin allowlists.
      httpOrigins: p.httpOrigins,
      // Surface so clients can enforce api.http.post path allowlists.
      apiPostPaths: p.apiPostPaths,
      // Which outside pages the plugin's own frames may embed.
      frameOrigins: p.frameOrigins,
      // Which credentials the plugin may use through the proxy; no secrets.
      credentials: p.credentials,
      // Per-user settings schema, captured from the manifest at upload/load
      // time so the client can render the settings UI without re-parsing.
      settingsSchema: p.settingsSchema,
      // Plugin-declared i18n tables, so the sandbox can localize plugin
      // strings via api.i18n.t().
      locales: p.locales,
      // Advertise the opt-in and its non-secret default. Saved settings
      // still go through the public-config endpoint with its normal checks.
      ...(!p.damaged && p.permissions.includes('admin:config') && p.configSchema?.mailboxDisplayNamesV1?.type === 'string'
        ? { mailboxLabelDefault: typeof p.configSchema.mailboxDisplayNamesV1.default === 'string'
          ? p.configSchema.mailboxDisplayNamesV1.default : '' } : {}),
    }));
    // Installed but not handed out now (turned off, or reaching outside hosts
    // while the no-third-party mode is on): listed as stopped with nothing a
    // browser could run, so it stops the plugin and keeps its data. Turning
    // it on again brings everything back as the user left it.
    for (const s of stopped) {
      plugins.push({ id: s.id, name: s.name, version: s.version, type: s.type, refused: true, stopped: s.reason });
    }

    // Only serve enabled themes
    const themes = themeRegistry.themes
      .filter(t => t.enabled)
      .map(t => ({
        id: t.id,
        name: t.name,
        version: t.version,
        author: t.author,
        description: t.description,
        variants: t.variants,
        forceEnabled: t.forceEnabled || false,
        hasSkin: t.hasSkin || false,
        ...(t.layout ? { layout: t.layout } : {}),
        contentHash: t.contentHash,
      }));

    return NextResponse.json(
      { plugins, themes },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    const unavailable = storeUnavailableResponse(error);
    if (unavailable) return unavailable;
    return internalServerError('Plugin list error', error);
  }
});
