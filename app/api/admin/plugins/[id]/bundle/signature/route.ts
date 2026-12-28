import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { isBundleMismatch } from '@/lib/admin/plugin-registry';
import { frameSignatures, getPluginHybridSignature, getPluginSignature, statementFor } from '@/lib/admin/plugin-bundle-signatures';
import { hasHybridKey, isSigningKeyMismatch, signBytes, signStatementHybrid } from '@/lib/admin/plugin-signing';
import { servedBundle } from '@/lib/admin/plugin-bundle-serving';
import { storedDataUnavailableResponse } from '@/lib/stored-data-errors';
import type { BundleSignature } from '@/lib/plugin-sandbox/protocol';
import { ALG_ED25519 } from '@/lib/pqc/ids';

/** A signature that can't be made is left out: the client then refuses what needed it. A replica with other keys answers 503. */
async function attempt<T>(make: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await make();
  } catch (error) {
    if (isSigningKeyMismatch(error)) throw error;
    return fallback;
  }
}

const ed25519 = (signature: string | null): BundleSignature | null => (signature ? { alg: ALG_ED25519, signature } : null);

/**
 * GET /api/admin/plugins/[id]/bundle/signature - the signatures of the bundle
 * the bundle route serves, every algorithm the server signs with:
 *
 *   { "bundleHash": "<SHA-256 of the bundle, hex>",
 *     "signatures": [ { "alg": "ed25519", "signature": "<base64>" },
 *                     { "alg": "mldsa65-ed25519", "statement": "<JSON>", "signature": "<base64>" } ],
 *     "frameSignatures": [ ...the same for a privileged frame, privileged plugins only ] }
 *
 * The hybrid signatures cover a statement of the plugin's id, version, tier,
 * permissions and bundle hash (lib/plugin-sandbox/bundle-statement.ts). Only
 * what was signed at install is served; frame signatures only for code whose
 * install signatures hold. A body, not headers: a hybrid signature is 4.5 kB
 * of base64, past what proxies take in response headers. Same access rules as
 * the bundle. A replica without the deployment's keys answers 503.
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
    // Throws on a replica whose keys aren't the deployment's.
    try {
      await hasHybridKey();
    } catch (error) {
      if (isSigningKeyMismatch(error) || storedDataUnavailableResponse(error)) throw error;
      return NextResponse.json(
        { error: 'Plugin signing does not work on this server; the administrator sees why on the Plugins page.' },
        { status: 503, headers: { 'Retry-After': '60', 'Cache-Control': 'no-store' } },
      );
    }

    // Dev plugins are signed as served, like their Ed25519 header; installed ones carry what was made at install.
    const dev = served.kind === 'dev';
    const signatures = dev
      ? [ed25519(await attempt(() => signBytes(code), null)), await attempt(() => signStatementHybrid(statementFor(plugin, code), 'install'), null)]
      : [ed25519(await getPluginSignature(id, code, plugin.bundleHash)), await getPluginHybridSignature(plugin, code)];
    const body: { bundleHash: string; signatures: BundleSignature[]; frameSignatures?: BundleSignature[] } = {
      bundleHash: createHash('sha256').update(code).digest('hex'),
      signatures: signatures.filter((s): s is BundleSignature => s !== null),
    };
    const frame = await attempt(() => frameSignatures(plugin, code, { trusted: dev }), []);
    if (frame.length > 0) body.frameSignatures = frame;
    return NextResponse.json(body, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (isBundleMismatch(error)) {
      return NextResponse.json({ error: (error as Error).message }, { status: 409, headers: { 'Cache-Control': 'no-store' } });
    }
    if (isSigningKeyMismatch(error)) {
      return NextResponse.json(
        { error: 'This instance signs plugins with different keys than the other instances; ask the administrator to give them the same keys.' },
        { status: 503, headers: { 'Retry-After': '60', 'Cache-Control': 'no-store' } },
      );
    }
    const unavailable = storedDataUnavailableResponse(error);
    if (unavailable) return unavailable;
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
}
