import { NextRequest, NextResponse } from 'next/server';
import { isBundleMismatch } from '@/lib/admin/plugin-registry';
import { frameSignatures, getPluginSignature } from '@/lib/admin/plugin-bundle-signatures';
import { signBytes, isSigningKeyMismatch } from '@/lib/admin/plugin-signing';
import { servedBundle } from '@/lib/admin/plugin-bundle-serving';
import { storeUnavailableResponse } from '@/lib/admin/store-unavailable-response';
import { FRAME_SIGNATURE_HEADER } from '@/lib/plugin-sandbox/protocol';
import { ALG_ED25519 } from '@/lib/pqc/ids';

async function safeSign(code: string): Promise<string | null> {
  try { return await signBytes(code); } catch { return null; }
}

/**
 * The Ed25519 frame signature, for frames of older versions. Only for code
 * whose install signature holds (frameSignatures); without it a frame on the
 * plugin origin refuses the bundle, so a failure here is not fatal to the route.
 */
async function frameHeader(plugin: Parameters<typeof frameSignatures>[0], code: string, trusted: boolean): Promise<string | null> {
  try {
    return (await frameSignatures(plugin, code, { trusted, hybrid: false })).find((s) => s.alg === ALG_ED25519)?.signature ?? null;
  } catch (error) {
    if (isSigningKeyMismatch(error)) throw error;
    return null;
  }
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
      const frameSignature = await frameHeader(plugin, code, true);
      if (frameSignature) headers[FRAME_SIGNATURE_HEADER] = frameSignature;
      return new NextResponse(code, { headers });
    }

    // The registry's bundleHash is the ETag. A URL that names that hash
    // (bundle-fetch.ts bundleUrl) always means the same bytes, so the browser
    // keeps it; any other URL is revalidated on every request (a matching
    // If-None-Match gets 304 with no body). Private: bundles go to signed-in
    // users only, and the client still asks /api/plugins which may run.
    const etag = plugin.bundleHash ? `"${plugin.bundleHash}"` : undefined;
    const immutable = !!plugin.bundleHash && request.nextUrl.searchParams.get('v') === plugin.bundleHash;
    const headers: Record<string, string> = {
      'Content-Type': 'application/javascript; charset=utf-8',
      'Cache-Control': immutable ? 'private, max-age=31536000, immutable' : 'private, no-cache, must-revalidate',
    };
    if (etag) headers['ETag'] = etag;

    const signature = await getPluginSignature(id, code, plugin.bundleHash);
    if (signature) headers['X-Bundle-Signature'] = signature;
    // What a frame on the plugin origin checks before it runs the bundle
    // (lib/plugin-sandbox/protocol.ts). For privileged plugins only.
    const frameSignature = await frameHeader(plugin, code, false);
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
    // Before the store's outage: a key mismatch is one by name, and its own text says what to do.
    if (isSigningKeyMismatch(error)) {
      return NextResponse.json(
        { error: 'This instance signs plugins with different keys than the other instances; ask the administrator to give them the same keys.' },
        { status: 503, headers: { 'Retry-After': '60', 'Cache-Control': 'no-store' } },
      );
    }
    const unavailable = storeUnavailableResponse(error);
    if (unavailable) return unavailable;
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
}
