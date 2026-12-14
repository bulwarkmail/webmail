import { NextRequest, NextResponse } from 'next/server';
import { requireAdminAuth } from '@/lib/admin/session';
import { pluginSigningStatus } from '@/lib/admin/plugin-signature-backfill';
import { storeUnavailableResponse } from '@/lib/admin/store-unavailable-response';
import { internalServerError } from '@/lib/api/responses';

/**
 * GET /api/admin/plugin-signing - how plugin bundles are signed here, for the
 * admin's plugins page:
 *
 *   { "state": "hybrid" | "ed25519-only", "sources": { "ed25519", "hybrid" }, "refused": [ { "id", "name", "reason" } ] }
 *   { "state": "broken", "message": "<why, and what to do>", "refused": [] }
 *
 * `sources` says where each key comes from: "file" (a *_FILE variable),
 * "config" (the admin config dir) or "store" (the shared store). `refused`
 * lists installed plugins browsers refuse, to be installed again.
 */
export async function GET(request: NextRequest) {
  try {
    const result = await requireAdminAuth(request);
    if ('error' in result) return result.error;
    return NextResponse.json(await pluginSigningStatus(), { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const unavailable = storeUnavailableResponse(error);
    if (unavailable) return unavailable;
    return internalServerError('Plugin signing status error', error);
  }
}
