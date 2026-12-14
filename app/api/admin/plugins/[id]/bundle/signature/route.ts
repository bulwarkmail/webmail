import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { getPluginHybridSignature, getPluginSignature, isBundleMismatch } from '@/lib/admin/plugin-registry';
import { signBundleHybrid, signBytes, signPrivilegedFrameBundle, signPrivilegedFrameBundleHybrid } from '@/lib/admin/plugin-signing';
import { runsPrivileged, servedBundle } from '@/lib/admin/plugin-bundle-serving';
import { storeUnavailableResponse } from '@/lib/admin/store-unavailable-response';
import type { BundleSignature } from '@/lib/plugin-sandbox/protocol';
import { ALG_ED25519 } from '@/lib/pqc/ids';

/** A failed signature is left out: the client then refuses what needed it. */
async function attempt(make: () => Promise<BundleSignature | null>): Promise<BundleSignature | null> {
  try { return await make(); } catch { return null; }
}

const ed25519 = (signature: string | null): BundleSignature | null => (signature ? { alg: ALG_ED25519, signature } : null);

/**
 * GET /api/admin/plugins/[id]/bundle/signature - the signatures of the bundle
 * the bundle route serves, every algorithm the server signs with:
 *
 *   { "bundleHash": "<SHA-256 of the bundle, hex>",
 *     "signatures": [ { "alg": "ed25519", "signature": "<base64>" },
 *                     { "alg": "mldsa65-ed25519", "signature": "<base64>" } ],
 *     "frameSignatures": [ ...the same for a privileged frame, privileged plugins only ] }
 *
 * A body, not headers: a hybrid signature is 4.5 kB of base64, past what
 * proxies take in response headers. Same access rules as the bundle.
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

    // Dev plugins are signed as served, like their Ed25519 header; installed ones carry what was made at install.
    const signatures = served.kind === 'dev'
      ? [ed25519(await signBytes(code).catch(() => null)), await attempt(() => signBundleHybrid(code))]
      : [ed25519(await getPluginSignature(id, code, plugin.bundleHash)), await getPluginHybridSignature(id, code, plugin.bundleHash)];
    const body: { bundleHash: string; signatures: BundleSignature[]; frameSignatures?: BundleSignature[] } = {
      bundleHash: createHash('sha256').update(code).digest('hex'),
      signatures: signatures.filter((s): s is BundleSignature => s !== null),
    };
    if (runsPrivileged(plugin)) {
      const frame = [
        ed25519(await signPrivilegedFrameBundle(code).catch(() => null)),
        await attempt(() => signPrivilegedFrameBundleHybrid(code)),
      ];
      body.frameSignatures = frame.filter((s): s is BundleSignature => s !== null);
    }
    return NextResponse.json(body, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (isBundleMismatch(error)) {
      return NextResponse.json({ error: (error as Error).message }, { status: 409, headers: { 'Cache-Control': 'no-store' } });
    }
    const unavailable = storeUnavailableResponse(error);
    if (unavailable) return unavailable;
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
}
