import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { canSeeInstanceDetails, signedInIdentity } from '@/lib/auth/instance-details';
import { configManager } from '@/lib/admin/config-manager';
import { listedPlugins } from '@/lib/admin/listed-plugins';
import { getPluginConfig } from '@/lib/admin/plugin-config';
import { ordinarySettings } from '@/lib/plugin-secrets/sealed';
import { storeUnavailableResponse } from '@/lib/admin/store-unavailable-response';
import { internalServerError } from '@/lib/api/responses';
import { getPluginRegistry } from '@/lib/admin/plugin-registry';
import { listDevPlugins } from '@/lib/admin/plugin-dev';
import { EXTENSION_ID_RE } from '@/lib/admin/extension-id';
import { noStore } from '@/lib/api/no-store';

/** How many ids a browser may ask about at once. */
const MAX_KNOWN = 100;

/**
 * GET /api/plugins/revisions - what an open browser compares to learn about an
 * admin's change without loading the whole plugin list:
 *
 *   { plugins: { [pluginId]: { config: "<revision>", updatedAt } }, gone: [pluginId], stopped: [pluginId] }
 *
 * The ids are the ones GET /api/plugins lists. `config` is a hash of the
 * plugin's admin settings that any signed-in user may read (what
 * plugin.getConfig returns), so it changes when one of them does and says
 * nothing about secrets. Every instance reads the same store, so the answer
 * is the same whichever instance a browser reaches.
 *
 * `?known=a,b` names the administrator's plugins running in the browser;
 * `gone` lists those of them the server has no more at all (the admin removed
 * them, not merely turned them off), so the browser can run their onUninstall
 * and remove their data. `stopped` lists those the server still has but no
 * longer hands out (turned off, or outside hosts in the no-third-party mode):
 * the browser stops them and keeps their data. Both name only ids the
 * browser sent.
 *
 * The browser asks when the policy refreshes (tab back in view, at most once
 * a minute, and every 15 minutes), only while a plugin listens for config
 * changes or the plugin list may be stale (lib/plugin-sandbox/config-events.ts).
 */
export const GET = noStore(async function GET(request: NextRequest) {
  if (!(await canSeeInstanceDetails(request))) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }
  try {
    await configManager.ensureLoaded();
    const [listed, registry, dev] = await Promise.all([listedPlugins(() => signedInIdentity(request)), getPluginRegistry(), listDevPlugins()]);
    const installed = new Set([...registry.plugins.map((p) => p.id), ...dev.map((e) => e.plugin.id)]);
    const known = (request.nextUrl.searchParams.get('known') ?? '').split(',').filter((id) => EXTENSION_ID_RE.test(id)).slice(0, MAX_KNOWN);
    const gone = [...new Set(known)].filter((id) => !installed.has(id));
    const listedIds = new Set(listed.map((p) => p.id));
    const stopped = [...new Set(known)].filter((id) => installed.has(id) && !listedIds.has(id));
    const entries = await Promise.all(listed.map(async (p) => {
      const config = ordinarySettings(await getPluginConfig(p.id), p.configSchema);
      const revision = createHash('sha256').update(stableJson(config)).digest('base64url').slice(0, 16);
      return [p.id, { config: revision, ...(p.updatedAt ? { updatedAt: p.updatedAt } : {}) }] as const;
    }));
    return NextResponse.json({ plugins: Object.fromEntries(entries), gone, stopped }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const unavailable = storeUnavailableResponse(error);
    if (unavailable) return unavailable;
    return internalServerError('Plugin revisions error', error);
  }
});

/** JSON with sorted keys, so the same settings always hash the same. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stableJson((value as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}
