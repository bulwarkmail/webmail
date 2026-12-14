import { NextRequest, NextResponse } from 'next/server';
import { getPluginBundle, getPlugin, getPluginSignature, isBundleMismatch } from '@/lib/admin/plugin-registry';
import { getDevPlugin, readDevBundle } from '@/lib/admin/plugin-dev';
import { signBytes, signPrivilegedFrameBundle } from '@/lib/admin/plugin-signing';
import { canSeeInstanceDetails } from '@/lib/auth/instance-details';
import { storeUnavailableResponse } from '@/lib/admin/store-unavailable-response';
import { devicePolicyPluginRefusal } from '@/lib/desktop/server-policy';
import { FRAME_SIGNATURE_HEADER } from '@/lib/plugin-sandbox/protocol';
import { EXTENSION_ID_RE } from '@/lib/admin/extension-id';

async function safeSign(code: string): Promise<string | null> {
  try { return await signBytes(code); } catch { return null; }
}

/**
 * Whether the browser runs this plugin in a privileged frame at all
 * (lib/plugin-sandbox/tier.ts): the tier and the crypto:full permission. A
 * plugin it refuses there gets no frame signature either, so its code never
 * runs on the plugin origin, next to what the privileged plugins keep.
 */
function runsPrivileged(plugin: { tier?: string; permissions?: unknown }): boolean {
  return plugin.tier === 'privileged' && Array.isArray(plugin.permissions) && plugin.permissions.includes('crypto:full');
}

/** Without it a frame on the plugin origin refuses the bundle, so a failure here is not fatal to the route. */
async function safeSignForFrame(code: string): Promise<string | null> {
  try { return await signPrivilegedFrameBundle(code); } catch { return null; }
}

/**
 * GET /api/admin/plugins/[id]/bundle - Serve plugin JS bundle
 *
 * Serves bundles to signed-in users so the client-side plugin loader can fetch them.
 * Only serves plugins that exist in the registry and are enabled.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  // Bundles are delivered to signed-in users only, like the plugin list
  // that names them (/api/plugins).
  if (!(await canSeeInstanceDetails(request))) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }
  try {
    const { id } = await params;

    // Validate ID format to prevent path traversal
    if (!EXTENSION_ID_RE.test(id)) {
      return NextResponse.json({ error: 'Invalid plugin ID' }, { status: 400 });
    }

    const refused = devicePolicyPluginRefusal(id);
    if (refused) return refused;

    // Dev plugins are read (and optionally bundled) straight from disk and
    // served with no caching so every refresh picks up the latest source.
    const devEntry = await getDevPlugin(id);
    if (devEntry) {
      const code = await readDevBundle(devEntry);
      const signature = await safeSign(code);
      const headers: Record<string, string> = {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'no-store',
        'ETag': `"${devEntry.plugin.bundleHash}"`,
        'Content-Length': String(Buffer.byteLength(code, 'utf-8')),
      };
      if (signature) headers['X-Bundle-Signature'] = signature;
      const frameSignature = runsPrivileged(devEntry.plugin) ? await safeSignForFrame(code) : null;
      if (frameSignature) headers[FRAME_SIGNATURE_HEADER] = frameSignature;
      return new NextResponse(code, { headers });
    }

    const plugin = await getPlugin(id);
    if (!plugin) {
      return NextResponse.json({ error: 'Plugin not found' }, { status: 404 });
    }

    if (!plugin.enabled) {
      return NextResponse.json({ error: 'Plugin is disabled' }, { status: 403 });
    }

    const code = await getPluginBundle(id, plugin.bundleHash);
    if (!code) {
      return NextResponse.json({ error: 'Bundle not found' }, { status: 404 });
    }

    // Use the registry's bundleHash as the ETag so the browser can revalidate
    // cheaply. Cache-Control: no-cache forces revalidation on every request,
    // but a matching If-None-Match returns 304 with no body.
    const etag = plugin.bundleHash ? `"${plugin.bundleHash}"` : undefined;
    const headers: Record<string, string> = {
      'Content-Type': 'application/javascript; charset=utf-8',
      'Cache-Control': 'private, no-cache, must-revalidate',
    };
    if (etag) headers['ETag'] = etag;

    const signature = await getPluginSignature(id, code, plugin.bundleHash);
    if (signature) headers['X-Bundle-Signature'] = signature;
    // What a frame on the plugin origin checks before it runs the bundle
    // (lib/plugin-sandbox/protocol.ts). For privileged plugins only.
    const frameSignature = runsPrivileged(plugin) ? await safeSignForFrame(code) : null;
    if (frameSignature) headers[FRAME_SIGNATURE_HEADER] = frameSignature;

    if (etag && request.headers.get('if-none-match') === etag) {
      return new NextResponse(null, { status: 304, headers });
    }

    headers['Content-Length'] = String(Buffer.byteLength(code, 'utf-8'));
    return new NextResponse(code, { headers });
  } catch (error) {
    // Logged where it was found. 409 on every replica alike.
    if (isBundleMismatch(error)) {
      return NextResponse.json({ error: (error as Error).message }, { status: 409, headers: { 'Cache-Control': 'no-store' } });
    }
    const unavailable = storeUnavailableResponse(error);
    if (unavailable) return unavailable;
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
}
