import { NextResponse } from 'next/server';
import { readJsonBody } from '@/lib/api/json-body';
import { noStore } from '@/lib/api/no-store';
import { adminConfigDocs } from '@/lib/admin/admin-store';
import { auditLog } from '@/lib/admin/audit';
import { configManager } from '@/lib/admin/config-manager';
import { configWriteErrorResponse } from '@/lib/admin/config-read-only-response';
import { ACCESS_FILE, duplicateRoleName, enabled, readAccess, validateAccess } from '@/lib/admin/delegation';
import { grantsAdminAccess } from '@/lib/admin/jmap-servers';
import { configuredJmapServerUrl, configuredJmapServers } from '@/lib/stalwart/upstream';
import { assertWritable, isConfigReadOnly } from '@/lib/admin/paths';
import { getClientIP, requireAdminAuth } from '@/lib/admin/session';
import { jsonError } from '@/lib/api/responses';
import { envFlag } from '@/lib/env-flag';

async function issuers() {
  await configManager.ensureLoaded();
  const main = configuredJmapServerUrl();
  const servers = configuredJmapServers();
  return [...new Set([main, ...servers.map(s => s.url)].filter(url => url && grantsAdminAccess(url, main, servers)))];
}

export const GET = noStore(async function GET(request: Request) {
  try {
    const auth = await requireAdminAuth(request);
    if ('error' in auth) return auth.error;
    if (!enabled()) return NextResponse.json({ enabled: false });
    return NextResponse.json({
      enabled: true, readOnly: isConfigReadOnly(), inventory: envFlag('ADMIN_SESSION_INVENTORY') === true,
      servers: await issuers(), ...await readAccess(),
    });
  } catch (cause) {
    return configWriteErrorResponse(cause) ?? jsonError('Could not load delegated access', 500);
  }
});

export const PUT = noStore(async function PUT(request: Request) {
  try {
    const auth = await requireAdminAuth(request);
    if ('error' in auth) return auth.error;
    if (!enabled()) return jsonError('Delegation is disabled', 404);
    const input = await readJsonBody(request);
    if (duplicateRoleName(input?.policy?.roles)) {
      return jsonError('Rename duplicate custom roles before saving. Built-in role names are reserved.', 400);
    }
    const policy = validateAccess(input?.policy, await issuers());
    if (!policy || !(input.version === null || typeof input.version === 'string')) return jsonError('Invalid role or assignment', 400);
    const params = new URL(request.url).searchParams;
    if ([...params.keys()].some(key => key !== 'dryRun') || params.getAll('dryRun').length > 1 ||
        (params.has('dryRun') && !['true', 'false'].includes(params.get('dryRun')!))) {
      return jsonError('Use dryRun=true to preview a change', 400);
    }
    if (params.get('dryRun') === 'true') {
      return NextResponse.json({ policy, saved: false });
    }
    assertWritable('save delegated access');
    const before = await readAccess();
    const conflict = () => jsonError('Access changed. Reload before saving.', 409);
    if (before.version !== input.version) return conflict();
    const written = await adminConfigDocs().put(ACCESS_FILE, JSON.stringify(before.reviews.length ? { ...policy, reviews: before.reviews } : policy), { ifVersion: input.version });
    if (!written.ok) return conflict();
    await auditLog('admin.delegation', { before: before.policy, after: policy }, getClientIP(request));
    return NextResponse.json({ policy, version: written.version, saved: true });
  } catch (cause) {
    return configWriteErrorResponse(cause) ?? jsonError('Could not save delegated access', 500);
  }
});
