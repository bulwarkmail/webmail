import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { canSeeInstanceDetails } from '@/lib/auth/instance-details';
import { configManager } from '@/lib/admin/config-manager';
import { listedPlugins } from '@/lib/admin/listed-plugins';
import { getPluginConfig } from '@/lib/admin/plugin-config';
import { ordinarySettings } from '@/lib/plugin-secrets/sealed';
import { storeUnavailableResponse } from '@/lib/admin/store-unavailable-response';
import { internalServerError } from '@/lib/api/responses';

/**
 * GET /api/plugins/revisions - what an open browser compares to learn about an
 * admin's change without loading the whole plugin list:
 *
 *   { plugins: { [pluginId]: { config: "<revision>", updatedAt } } }
 *
 * The ids are the ones GET /api/plugins lists. `config` is a hash of the
 * plugin's admin settings that any signed-in user may read (what
 * plugin.getConfig returns), so it changes when one of them does and says
 * nothing about secrets. Every instance reads the same store, so the answer
 * is the same whichever instance a browser reaches.
 *
 * The browser asks when the policy refreshes (tab back in view, at most once
 * a minute, and every 15 minutes), only while a plugin listens for config
 * changes or the plugin list may be stale (lib/plugin-sandbox/config-events.ts).
 */
export async function GET(request: NextRequest) {
  if (!(await canSeeInstanceDetails(request))) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }
  try {
    await configManager.ensureLoaded();
    const listed = await listedPlugins();
    const entries = await Promise.all(listed.map(async (p) => {
      const config = ordinarySettings(await getPluginConfig(p.id), p.configSchema);
      const revision = createHash('sha256').update(stableJson(config)).digest('base64url').slice(0, 16);
      return [p.id, { config: revision, ...(p.updatedAt ? { updatedAt: p.updatedAt } : {}) }] as const;
    }));
    return NextResponse.json({ plugins: Object.fromEntries(entries) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const unavailable = storeUnavailableResponse(error);
    if (unavailable) return unavailable;
    return internalServerError('Plugin revisions error', error);
  }
}

/** JSON with sorted keys, so the same settings always hash the same. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stableJson((value as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}
