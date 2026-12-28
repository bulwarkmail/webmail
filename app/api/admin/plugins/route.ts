import { NextRequest, NextResponse } from 'next/server';
import { requireAdminAuth, getClientIP } from '@/lib/admin/session';
import { auditLog } from '@/lib/admin/audit';
import { storedDataUnavailableResponse } from '@/lib/stored-data-errors';
import {
  getPlugin,
  getPluginRegistry,
  savePlugin,
  deletePlugin as removePlugin,
  type ServerPlugin,
} from '@/lib/admin/plugin-registry';
import { listDevPlugins } from '@/lib/admin/plugin-dev';
import { isNoThirdPartyTrafficOn } from '@/lib/admin/third-party-mode';
import { pluginAllowedInMode } from '@/lib/outgoing-hosts';
import { invalidateFrameOriginsCache } from '@/lib/admin/csp-frame-origins';
import { cleanUpDeletedPlugin } from '@/lib/admin/extension-cleanup';
import { getPluginConfig, sealPluginSecrets } from '@/lib/admin/plugin-config';
import { grantsAdded, grantsOf, withSealedSettings } from '@/lib/admin/extension-grants';
import type { CredentialSpec } from '@/lib/plugin-secrets/credentials';
import { keptVersions, listHistory } from '@/lib/admin/extension-history';
import { ExtensionPackageError, readPluginPackage, suspiciousCode } from '@/lib/extension-package';
import { MAX_PLUGIN_SIZE } from '@/lib/plugin-types';
import { configWriteErrorResponse } from '@/lib/admin/config-read-only-response';
import { pluginSigningErrorResponse } from '@/lib/admin/plugin-signing-response';
import { devicePolicyPluginRefusal } from '@/lib/desktop/server-policy';
import { readJsonBody } from '@/lib/api/json-body';
import { internalServerError, invalidJsonBody } from '@/lib/api/responses';

/**
 * GET /api/admin/plugins - List all admin-managed plugins
 *
 * `heldBack` marks one that reaches outside hosts while the no-third-party
 * mode is on: no browser gets it then (lib/admin/listed-plugins.ts), also
 * when it is turned on here.
 */
export async function GET(request: NextRequest) {
  try {
    const result = await requireAdminAuth(request);
    if ('error' in result) return result.error;

    const [registry, devEntries, noThirdParty] = await Promise.all([
      getPluginRegistry(),
      listDevPlugins(),
      isNoThirdPartyTrafficOn(),
    ]);

    // Dev plugins win on id collision so admins see what users actually load.
    const devIds = new Set(devEntries.map(e => e.plugin.id));
    const merged = [
      ...devEntries.map(e => ({ ...e.plugin, dev: true as const, ...keptVersions([]) })),
      ...(await Promise.all(registry.plugins
        .filter(p => !devIds.has(p.id))
        .map(async p => ({
          ...p,
          dev: false as const,
          ...keptVersions(await listHistory('plugin', p.id).catch(() => [])),
        })))),
    ];
    return NextResponse.json(merged.map(p => (noThirdParty && !pluginAllowedInMode(p) ? { ...p, heldBack: true } : p)), {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    const unavailable = storedDataUnavailableResponse(error);
    if (unavailable) return unavailable;
    return internalServerError('Plugin list error', error);
  }
}

/**
 * POST /api/admin/plugins - Upload and install a plugin ZIP
 *
 * With the form field `review=1` nothing is saved: the answer says what the
 * package may do that the admin hasn't seen, `{ review: { name, version,
 * installedVersion?, added } }`. A first upload lists all it asks for
 * (permissions, hosts, POST paths, frame origins, credential servers, the
 * privileged tier), an upload over an installed plugin only what it adds to
 * the installed version (lib/admin/extension-grants.ts). The admin page shows
 * that and uploads again once the admin confirmed it. The answer to an
 * install says `updated` and `previousVersion` for an upload over an
 * installed plugin.
 */
export async function POST(request: NextRequest) {
  try {
    const result = await requireAdminAuth(request);
    if ('error' in result) return result.error;

    const ip = getClientIP(request);
    const formData = await request.formData();
    const file = formData.get('file') as File | null;

    if (!file) {
      return NextResponse.json({ error: 'Missing file' }, { status: 400 });
    }

    if (file.size > MAX_PLUGIN_SIZE) {
      return NextResponse.json({ error: 'Plugin ZIP exceeds 5 MB size limit' }, { status: 400 });
    }

    let pkg;
    try {
      pkg = await readPluginPackage(await file.arrayBuffer(), {
        appVersion: process.env.NEXT_PUBLIC_APP_VERSION,
      });
    } catch (err) {
      if (err instanceof ExtensionPackageError) {
        return NextResponse.json({ error: err.message }, { status: 400 });
      }
      throw err;
    }
    const { manifest, code } = pkg;

    const refused = devicePolicyPluginRefusal(manifest.id);
    if (refused) return refused;

    // Admin uploads reach every user, so the patterns a user upload only
    // warns about are refused here.
    const suspicious = suspiciousCode(code);
    if (suspicious.length > 0) {
      return NextResponse.json(
        { error: `Plugin rejected: contains ${suspicious.join(', ')}. These patterns are not allowed for security reasons.` },
        { status: 400 },
      );
    }

    // A new upload of an installed plugin is an update: keep whether the
    // admin had it enabled or forced instead of switching it on for everyone.
    const existing = await getPlugin(manifest.id);

    // What the admin hasn't seen: everything on a first upload (nothing is
    // stored yet, so which secret goes where is no question), what it adds
    // to the installed version on an update.
    if (formData.get('review') === '1') {
      const granted = grantsOf(manifest);
      const seen = existing
        ? withSealedSettings(grantsOf(existing), await getPluginConfig(manifest.id))
        : { ...grantsOf({ permissions: [] }), credentials: granted.credentials };
      return NextResponse.json({
        review: {
          name: manifest.name,
          version: manifest.version,
          ...(existing ? { installedVersion: existing.version } : {}),
          added: grantsAdded(seen, granted),
        },
      });
    }
    const now = new Date().toISOString();
    const plugin: ServerPlugin = {
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      author: manifest.author,
      description: manifest.description,
      type: manifest.type,
      ...(manifest.tier === 'privileged' ? { tier: 'privileged' } : {}),
      permissions: manifest.permissions,
      entrypoint: manifest.entrypoint,
      enabled: existing?.enabled ?? true,
      ...(existing?.forceEnabled !== undefined ? { forceEnabled: existing.forceEnabled } : {}),
      ...(existing?.defaultOff ? { defaultOff: true } : {}),
      ...(manifest.configSchema ? { configSchema: manifest.configSchema } : {}),
      ...(manifest.settingsSchema ? { settingsSchema: manifest.settingsSchema } : {}),
      ...(manifest.locales ? { locales: manifest.locales } : {}),
      ...(manifest.frameOrigins ? { frameOrigins: manifest.frameOrigins } : {}),
      ...(manifest.httpOrigins ? { httpOrigins: manifest.httpOrigins } : {}),
      ...(manifest.apiPostPaths ? { apiPostPaths: manifest.apiPostPaths } : {}),
      ...(manifest.credentials ? { credentials: manifest.credentials } : {}),
      installedAt: now,
      updatedAt: now,
      source: { kind: 'upload' },
    };
    const declaredFrameOrigins = plugin.frameOrigins ?? [];
    const declaredHttpOrigins = plugin.httpOrigins ?? [];
    const declaredApiPostPaths = plugin.apiPostPaths ?? [];

    // What is stored keeps its standing through the save: a secret stays one whatever
    // the uploaded version declares for its key, and a first install starts clean.
    await sealPluginSecrets(plugin.id, existing);
    await savePlugin(plugin, code);
    invalidateFrameOriginsCache();
    await auditLog('plugin.install', { id: plugin.id, name: plugin.name, version: plugin.version, frameOrigins: declaredFrameOrigins, httpOrigins: declaredHttpOrigins, apiPostPaths: declaredApiPostPaths }, ip);

    return NextResponse.json({ plugin, warnings: pkg.warnings, updated: !!existing, ...(existing ? { previousVersion: existing.version } : {}) });
  } catch (error) {
    const readOnly = configWriteErrorResponse(error);
    if (readOnly) return readOnly;
    const unsigned = pluginSigningErrorResponse(error);
    if (unsigned) return unsigned;
    return internalServerError('Plugin install error', error);
  }
}

/**
 * PATCH /api/admin/plugins - Update plugin metadata (enable/disable)
 * Body: { id: string, enabled?: boolean, forceEnabled?: boolean, defaultOff?: boolean }
 * `defaultOff` decides what users get while they haven't chosen: off when
 * true, on otherwise. `forceEnabled` keeps it on for everyone.
 */
export async function PATCH(request: NextRequest) {
  try {
    const result = await requireAdminAuth(request);
    if ('error' in result) return result.error;

    const ip = getClientIP(request);
    const json = await readJsonBody(request);
    if (json == null) return invalidJsonBody();
    const { id, enabled, forceEnabled, defaultOff } = json;

    if (!id || typeof id !== 'string') {
      return NextResponse.json({ error: 'Missing plugin id' }, { status: 400 });
    }
    if (typeof enabled !== 'boolean' && typeof forceEnabled !== 'boolean' && typeof defaultOff !== 'boolean') {
      return NextResponse.json({ error: 'enabled, forceEnabled or defaultOff must be a boolean' }, { status: 400 });
    }

    // Turning one off stays possible: the policy only stops what would run.
    if (enabled === true || forceEnabled === true) {
      const refused = devicePolicyPluginRefusal(id);
      if (refused) return refused;
    }

    const updates: { enabled?: boolean; forceEnabled?: boolean; defaultOff?: boolean } = {};
    if (typeof enabled === 'boolean') updates.enabled = enabled;
    if (typeof forceEnabled === 'boolean') updates.forceEnabled = forceEnabled;
    if (typeof defaultOff === 'boolean') updates.defaultOff = defaultOff;

    const { updatePluginMeta } = await import('@/lib/admin/plugin-registry');
    let updated = await updatePluginMeta(id, updates);
    if (!updated) {
      // Dev plugins (PLUGIN_DEV_DIR) aren't in the persisted registry, but
      // forceEnabled is canonical-stored in policy.forceEnabledPlugins on the
      // client. Skip the registry write and return the live dev plugin so the
      // policy save path can proceed.
      const devEntries = await listDevPlugins();
      const devEntry = devEntries.find(e => e.plugin.id === id);
      if (!devEntry) {
        return NextResponse.json({ error: 'Plugin not found' }, { status: 404 });
      }
      updated = { ...devEntry.plugin, ...updates };
    }

    // Enable/disable changes the set of plugins contributing frame origins.
    if (typeof updates.enabled === 'boolean' || typeof updates.forceEnabled === 'boolean') {
      invalidateFrameOriginsCache();
    }

    await auditLog('plugin.update', { id, ...updates }, ip);
    return NextResponse.json({ plugin: updated });
  } catch (error) {
    const readOnly = configWriteErrorResponse(error);
    if (readOnly) return readOnly;
    return internalServerError('Plugin update error', error);
  }
}

/**
 * DELETE /api/admin/plugins - Remove a plugin
 * Body: { id: string }
 */
export async function DELETE(request: NextRequest) {
  try {
    const result = await requireAdminAuth(request);
    if ('error' in result) return result.error;

    const ip = getClientIP(request);
    const json = await readJsonBody(request);
    if (json == null) return invalidJsonBody();
    const { id } = json;

    if (!id || typeof id !== 'string') {
      return NextResponse.json({ error: 'Missing plugin id' }, { status: 400 });
    }

    // Read first: its manifest says how to revoke what users connected for it.
    const entry = await getPlugin(id);
    const removed = await removePlugin(id);
    if (!removed) {
      return NextResponse.json({ error: 'Plugin not found' }, { status: 404 });
    }
    await cleanUpDeletedPlugin(id, { credentials: (entry as { credentials?: Record<string, CredentialSpec> } | null)?.credentials });

    invalidateFrameOriginsCache();
    await auditLog('plugin.delete', { id }, ip);
    return NextResponse.json({ success: true });
  } catch (error) {
    const readOnly = configWriteErrorResponse(error);
    if (readOnly) return readOnly;
    return internalServerError('Plugin delete error', error);
  }
}
