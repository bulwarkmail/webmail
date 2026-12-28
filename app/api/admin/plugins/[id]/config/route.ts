import { NextRequest, NextResponse } from 'next/server';
import { getPlugin } from '@/lib/admin/plugin-registry';
import { getDevPlugin } from '@/lib/admin/plugin-dev';
import { getPluginConfig, setPluginConfig, deletePluginConfigKey } from '@/lib/admin/plugin-config';
import { getClientIP, requireAdminAuth } from '@/lib/admin/session';
import { auditLog } from '@/lib/admin/audit';
import { getLiveStalwartCredentials } from '@/lib/stalwart/credentials';
import { mayUseOrganisation } from '@/lib/auth/instance-details';
import { configWriteErrorResponse } from '@/lib/admin/config-read-only-response';
import { storedDataUnavailableResponse } from '@/lib/stored-data-errors';
import { SECRET_MASK, adminSettings, declarationOf, isOrdinarySetting, ordinarySettings } from '@/lib/plugin-secrets/sealed';
import { EXTENSION_ID_RE } from '@/lib/admin/extension-id';
import { notAuthenticated } from '@/lib/api/responses';
import { readJsonBody } from '@/lib/api/json-body';
import { credentialOriginProblem } from '@/lib/plugin-secrets/credentials';
import { noStore } from '@/lib/api/no-store';
import { internalServerError } from '@/lib/api/responses';

/** Resolve a plugin from the persisted registry first, then PLUGIN_DEV_DIR. */
async function resolvePlugin(id: string) {
  const registered = await getPlugin(id);
  if (registered) return registered;
  const dev = await getDevPlugin(id);
  return dev?.plugin ?? null;
}

/**
 * GET /api/admin/plugins/[id]/config - Read plugin config
 *
 * - Admin sessions receive only a presence mask for secret fields.
 * - Authenticated mailbox users (the plugin running in their browser)
 *   receive only non-secret fields.
 * - A value that was stored as a secret is never among the non-secret
 *   fields, whatever the installed version declares for its key; the
 *   setting then reads as unset until an admin enters a new value.
 * - Anonymous callers are rejected so unauthenticated visitors cannot
 *   enumerate plugin secrets.
 */
export const GET = noStore(async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;

    if (!EXTENSION_ID_RE.test(id)) {
      return NextResponse.json({ error: 'Invalid plugin ID' }, { status: 400 });
    }

    // ?public=1: only the fields any signed-in user may see, even for an
    // admin. The plugin API uses it so a plugin never gets secrets just
    // because the user is also signed in to the admin dashboard.
    const publicOnly = request.nextUrl.searchParams.get('public') === '1';
    const adminAuth = await requireAdminAuth(request);
    const isAdmin = !publicOnly && !('error' in adminAuth);

    if (!isAdmin) {
      const creds = await getLiveStalwartCredentials(request);
      if (!creds || !(await mayUseOrganisation(request, creds))) return notAuthenticated();
    }

    const plugin = await resolvePlugin(id);
    if (!plugin) {
      return NextResponse.json({ error: 'Plugin not found' }, { status: 404 });
    }

    const config = await getPluginConfig(id);

    // A value stored as a secret stays one whatever the installed version
    // declares for its key: users never get it, and the admin's page gets a mask only
    // while the field is still a secret (lib/plugin-secrets/sealed.ts).
    const response = isAdmin
      ? adminSettings(config, plugin.configSchema)
      : ordinarySettings(config, plugin.configSchema);

    return NextResponse.json(response);
  } catch (error) {
    const unavailable = storedDataUnavailableResponse(error);
    if (unavailable) return unavailable;
    return internalServerError('Plugin config read error', error);
  }
});

/**
 * PUT /api/admin/plugins/[id]/config - Set a config key
 *
 * Body: { key: string, value: unknown }
 * Requires admin authentication (checked via admin session).
 */
export const PUT = noStore(async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const result = await requireAdminAuth(request);
    if ('error' in result) return result.error;

    const { id } = await params;

    if (!EXTENSION_ID_RE.test(id)) {
      return NextResponse.json({ error: 'Invalid plugin ID' }, { status: 400 });
    }

    const plugin = await resolvePlugin(id);
    if (!plugin) {
      return NextResponse.json({ error: 'Plugin not found' }, { status: 404 });
    }

    const body: { key?: string; value?: unknown } = await readJsonBody(request);
    if (body === undefined) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });

    if (!body.key || typeof body.key !== 'string') {
      return NextResponse.json({ error: 'key is required and must be a string' }, { status: 400 });
    }

    // Validate key format (alphanumeric, hyphens, underscores, dots)
    if (!/^[a-zA-Z0-9._-]+$/.test(body.key)) {
      return NextResponse.json({ error: 'Invalid key format' }, { status: 400 });
    }

    if (plugin.configSchema && !plugin.configSchema[body.key]) {
      return NextResponse.json(
        { error: 'Key is not declared in the plugin configSchema' },
        { status: 400 },
      );
    }

    const declaration = declarationOf(plugin.configSchema, body.key);
    if (declaration?.type === 'secret' && body.value === SECRET_MASK) {
      return NextResponse.json({ ok: true });
    }

    // A server the proxy could never reach would leave the plugin's users
    // with "not set up": refuse it and say how to fix it.
    const originProblem = credentialOriginProblem(plugin.credentials, body.key, body.value);
    if (originProblem) return NextResponse.json({ error: originProblem }, { status: 400 });

    // Stored with how the field is declared now: plain only into a field of
    // an ordinary kind, a secret otherwise, and it stays what it was stored as
    // when a later version declares the key differently.
    const kind = isOrdinarySetting(declaration) ? 'plain' : 'secret';
    await setPluginConfig(id, body.key, body.value, kind);
    // The setting's name only: any value may be a secret, or name one.
    await auditLog('plugin.config', { id, setting: body.key }, getClientIP(request));
    return NextResponse.json({ ok: true });
  } catch (error) {
    const readOnly = configWriteErrorResponse(error);
    if (readOnly) return readOnly;
    return internalServerError('Plugin config save error', error);
  }
});

/**
 * DELETE /api/admin/plugins/[id]/config - Delete a config key
 *
 * Body: { key: string }
 */
export const DELETE = noStore(async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const result = await requireAdminAuth(request);
    if ('error' in result) return result.error;

    const { id } = await params;

    if (!EXTENSION_ID_RE.test(id)) {
      return NextResponse.json({ error: 'Invalid plugin ID' }, { status: 400 });
    }

    const body: { key?: string } = await readJsonBody(request);
    if (body === undefined) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });

    if (!body.key || typeof body.key !== 'string') {
      return NextResponse.json({ error: 'key is required' }, { status: 400 });
    }

    if (await deletePluginConfigKey(id, body.key)) {
      await auditLog('plugin.config', { id, setting: body.key, removed: true }, getClientIP(request));
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    const readOnly = configWriteErrorResponse(error);
    if (readOnly) return readOnly;
    return internalServerError('Plugin config delete error', error);
  }
});
