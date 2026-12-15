import { NextResponse } from 'next/server';
import { getPublicKeyDocument, isSigningKeyMismatch } from '@/lib/admin/plugin-signing';
import { logger } from '@/lib/logger';
import { storeUnavailableResponse } from '@/lib/admin/store-unavailable-response';
import { errorMessage } from '@/lib/error-message';

/**
 * GET /api/plugin-signing-pubkey
 *
 * Returns the host's public keys so the sandboxed plugin loader can verify
 * bundle signatures before evaluation:
 *
 *   { "algorithm": "ed25519", "publicKey": "<base64, raw 32 bytes>",
 *     "keys": [ { "alg": "mldsa65-ed25519", "publicKey": "<base64, 1984 bytes>" } ] }
 *
 * The first two fields are what clients of older versions read. `keys` is
 * empty where the server has no hybrid key (read-only config without
 * PLUGIN_SIGNING_PQ_KEY_FILE). Public - every logged-in user needs it.
 *
 * The response is long-cache-eligible (the key rotates only when an operator
 * deletes the on-disk PEM), but we keep it `no-store` for simplicity. The
 * client caches the result in memory for the lifetime of the page.
 */
export async function GET() {
  try {
    return NextResponse.json(
      await getPublicKeyDocument(),
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (err) {
    if (isSigningKeyMismatch(err)) {
      // Logged by plugin-signing.ts with the key's source.
      return NextResponse.json(
        { error: 'This instance signs plugins with a different key than the other instances; ask the administrator to give them the same key.' },
        { status: 503, headers: { 'Retry-After': '60' } },
      );
    }
    const unavailable = storeUnavailableResponse(err);
    if (unavailable) return unavailable;
    logger.error('[plugin-signing-pubkey] load failed', { error: errorMessage(err) });
    return NextResponse.json({ error: 'Signing key unavailable' }, { status: 500 });
  }
}
