import { NextRequest, NextResponse } from 'next/server';
import { getPluginBundle, getPlugin, type ServerPlugin } from '@/lib/admin/plugin-registry';
import { getDevPlugin, readDevBundle } from '@/lib/admin/plugin-dev';
import { canSeeInstanceDetails } from '@/lib/auth/instance-details';
import { devicePolicyPluginRefusal } from '@/lib/desktop/server-policy';
import { EXTENSION_ID_RE } from '@/lib/admin/extension-id';

/**
 * A plugin bundle as the bundle route and its signature route serve it:
 * from a dev plugin on disk, or installed and enabled. Bundles go to signed-in
 * users only, like the plugin list that names them (/api/plugins).
 */
export type ServedBundle =
  | { kind: 'dev'; code: string; plugin: { tier?: string; permissions?: unknown; bundleHash?: string } }
  | { kind: 'installed'; code: string; plugin: ServerPlugin }
  | { kind: 'refused'; response: NextResponse };

const refuse = (response: NextResponse): ServedBundle => ({ kind: 'refused', response });

/** The bundle, or the response that refuses it. Store errors are thrown to the route. */
export async function servedBundle(request: NextRequest, id: string): Promise<ServedBundle> {
  if (!(await canSeeInstanceDetails(request))) {
    return refuse(NextResponse.json({ error: 'Not authenticated' }, { status: 401 }));
  }
  // Validate ID format to prevent path traversal
  if (!EXTENSION_ID_RE.test(id)) {
    return refuse(NextResponse.json({ error: 'Invalid plugin ID' }, { status: 400 }));
  }
  const refused = devicePolicyPluginRefusal(id);
  if (refused) return refuse(refused);

  // Dev plugins are read (and optionally bundled) straight from disk and
  // served with no caching so every refresh picks up the latest source.
  const devEntry = await getDevPlugin(id);
  if (devEntry) return { kind: 'dev', code: await readDevBundle(devEntry), plugin: devEntry.plugin };

  const plugin = await getPlugin(id);
  if (!plugin) return refuse(NextResponse.json({ error: 'Plugin not found' }, { status: 404 }));
  if (!plugin.enabled) return refuse(NextResponse.json({ error: 'Plugin is disabled' }, { status: 403 }));

  const code = await getPluginBundle(id, plugin.bundleHash);
  if (!code) return refuse(NextResponse.json({ error: 'Bundle not found' }, { status: 404 }));
  return { kind: 'installed', code, plugin };
}

/**
 * Whether the browser runs this plugin in a privileged frame at all
 * (lib/plugin-sandbox/tier.ts): the tier and the crypto:full permission. A
 * plugin it refuses there gets no frame signature either, so its code never
 * runs on the plugin origin, next to what the privileged plugins keep.
 */
export function runsPrivileged(plugin: { tier?: string; permissions?: unknown }): boolean {
  return plugin.tier === 'privileged' && Array.isArray(plugin.permissions) && plugin.permissions.includes('crypto:full');
}
