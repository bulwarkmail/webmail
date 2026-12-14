import { NextRequest, NextResponse } from 'next/server';
import { getPluginSignature, isBundleMismatch } from '@/lib/admin/plugin-registry';
import { signBytes, signPrivilegedFrameBundle } from '@/lib/admin/plugin-signing';
import { runsPrivileged, servedBundle } from '@/lib/admin/plugin-bundle-serving';
import { storeUnavailableResponse } from '@/lib/admin/store-unavailable-response';
import { FRAME_SIGNATURE_HEADER } from '@/lib/plugin-sandbox/protocol';

async function safeSign(code: string): Promise<string | null> {
  try { return await signBytes(code); } catch { return null; }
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
 *
 * The Ed25519 signatures travel in headers (X-Bundle-Signature and, for
 * privileged plugins, X-Bundle-Frame-Signature). The hybrid ones are too
 * large for a header and come from ./signature.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const served = await servedBundle(request, id);
    if (served.kind === 'refused') return served.response;
    const { code, plugin } = served;

    if (served.kind === 'dev') {
      const signature = await safeSign(code);
      const headers: Record<string, string> = {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'no-store',
        'ETag': `"${plugin.bundleHash}"`,
        'Content-Length': String(Buffer.byteLength(code, 'utf-8')),
      };
      if (signature) headers['X-Bundle-Signature'] = signature;
      const frameSignature = runsPrivileged(plugin) ? await safeSignForFrame(code) : null;
      if (frameSignature) headers[FRAME_SIGNATURE_HEADER] = frameSignature;
      return new NextResponse(code, { headers });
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
