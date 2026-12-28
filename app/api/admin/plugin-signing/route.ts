import { NextRequest, NextResponse } from 'next/server';
import { getClientIP, requireAdminAuth } from '@/lib/admin/session';
import { auditLog } from '@/lib/admin/audit';
import { pluginSigningStatus, signAsInstalled, SignAsInstalledError } from '@/lib/admin/plugin-signature-backfill';
import { storedDataUnavailableResponse } from '@/lib/stored-data-errors';
import { configWriteErrorResponse } from '@/lib/admin/config-read-only-response';
import { pluginSigningErrorResponse } from '@/lib/admin/plugin-signing-response';
import { readJsonBody } from '@/lib/api/json-body';
import { internalServerError, invalidJsonBody } from '@/lib/api/responses';

/**
 * GET /api/admin/plugin-signing - how plugin bundles are signed here, for the
 * admin's plugins page:
 *
 *   { "state": "none", "refused": [] }                       no plugin installed; no key is made
 *   { "state": "hybrid" | "ed25519-only", "sources": { "ed25519", "hybrid" }, "refused": [ ... ] }
 *   { "state": "broken", "message": "<why, and what to do>", "refused": [] }
 *
 * `sources` says where each key comes from: "file" (a *_FILE variable),
 * "config" (the admin config dir) or "store" (the shared store). `refused`
 * lists installed plugins browsers refuse: `{ id, name, reason, details? }`,
 * with `details` (version, tier, permissions, origins, paths, credentials,
 * bundle hash and the statement) when the code is there to sign.
 */
export async function GET(request: NextRequest) {
  try {
    const result = await requireAdminAuth(request);
    if ('error' in result) return result.error;
    return NextResponse.json(await pluginSigningStatus(), { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const unavailable = storedDataUnavailableResponse(error);
    if (unavailable) return unavailable;
    return internalServerError('Plugin signing status error', error);
  }
}

/**
 * POST /api/admin/plugin-signing - "Sign as installed":
 *
 *   { "plugins": [ { "id", "statement" } ] }
 *
 * Signs each listed plugin's stored code and entry as they are, with both
 * keys. `statement` is the one the GET showed; a plugin that changed since is
 * refused (409) and nothing is signed. Logged in the audit log.
 */
export async function POST(request: NextRequest) {
  try {
    const result = await requireAdminAuth(request);
    if ('error' in result) return result.error;
    const body = await readJsonBody(request);
    if (body == null) return invalidJsonBody();
    const listed: unknown[] = Array.isArray(body.plugins) ? body.plugins : [];
    const requested = listed.flatMap((p) => {
      const { id, statement } = (p ?? {}) as { id?: unknown; statement?: unknown };
      return typeof id === 'string' && typeof statement === 'string' ? [{ id, statement }] : [];
    });
    if (requested.length === 0 || requested.length !== listed.length || requested.length > 200) {
      return NextResponse.json({ error: 'List the plugins to sign, each with the id and statement the page showed' }, { status: 400 });
    }
    const signed = await signAsInstalled(requested);
    await auditLog('plugin.sign-as-installed', { plugins: signed }, getClientIP(request));
    return NextResponse.json({ success: true, signed });
  } catch (error) {
    if (error instanceof Error && error.name === 'SignAsInstalledError') {
      return NextResponse.json({ error: error.message }, { status: (error as SignAsInstalledError).status });
    }
    const readOnly = configWriteErrorResponse(error);
    if (readOnly) return readOnly;
    const unsigned = pluginSigningErrorResponse(error);
    if (unsigned) return unsigned;
    const unavailable = storedDataUnavailableResponse(error);
    if (unavailable) return unavailable;
    return internalServerError('Plugin signing error', error);
  }
}
