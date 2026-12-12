import { NextResponse } from 'next/server';
import { adminConfigDocs } from '@/lib/admin/admin-store';
import { auditLog } from '@/lib/admin/audit';
import { configManager } from '@/lib/admin/config-manager';
import { configWriteErrorResponse } from '@/lib/admin/config-read-only-response';
import { ACCESS_FILE, duplicateRoleName, enabled, readAccess, validateAccess } from '@/lib/admin/delegation';
import { grantsAdminAccess, parseJmapServers } from '@/lib/admin/jmap-servers';
import { assertWritable, isConfigReadOnly } from '@/lib/admin/paths';
import { getClientIP, requireAdminAuth } from '@/lib/admin/session';

const headers = { 'Cache-Control': 'no-store' };
function error(message: string, status: number) {
  return NextResponse.json({ error: message }, { status, headers });
}

async function issuers() {
  await configManager.ensureLoaded();
  const main = configManager.get<string>('jmapServerUrl', '') || process.env.JMAP_SERVER_URL || process.env.NEXT_PUBLIC_JMAP_SERVER_URL || '';
  const servers = parseJmapServers(configManager.get<unknown>('jmapServers', []));
  return [...new Set([main, ...servers.map(s => s.url)].filter(url => url && grantsAdminAccess(url, main, servers)))];
}

export async function GET(request: Request) {
  try {
    const auth = await requireAdminAuth(request);
    if ('error' in auth) return auth.error;
    if (!enabled()) return NextResponse.json({ enabled: false }, { headers });
    return NextResponse.json({
      enabled: true, readOnly: isConfigReadOnly(), inventory: process.env.ADMIN_SESSION_INVENTORY === 'true',
      servers: await issuers(), ...await readAccess(),
    }, { headers });
  } catch (cause) {
    return configWriteErrorResponse(cause) ?? error('Could not load delegated access', 500);
  }
}

export async function PUT(request: Request) {
  try {
    const auth = await requireAdminAuth(request);
    if ('error' in auth) return auth.error;
    if (!enabled()) return error('Delegation is disabled', 404);
    const input = await request.json().catch(() => null);
    if (duplicateRoleName(input?.policy?.roles)) {
      return error('Rename duplicate custom roles before saving. Built-in role names are reserved.', 400);
    }
    const policy = validateAccess(input?.policy, await issuers());
    if (!policy || !(input.version === null || typeof input.version === 'string')) return error('Invalid role or assignment', 400);
    const params = new URL(request.url).searchParams;
    if ([...params.keys()].some(key => key !== 'dryRun') || params.getAll('dryRun').length > 1 ||
        (params.has('dryRun') && !['true', 'false'].includes(params.get('dryRun')!))) {
      return error('Use dryRun=true to preview a change', 400);
    }
    if (params.get('dryRun') === 'true') {
      return NextResponse.json({ policy, saved: false }, { headers });
    }
    assertWritable('save delegated access');
    const before = await readAccess();
    const conflict = () => error('Access changed. Reload before saving.', 409);
    if (before.version !== input.version) return conflict();
    const written = await adminConfigDocs().put(ACCESS_FILE, JSON.stringify(before.reviews.length ? { ...policy, reviews: before.reviews } : policy), { ifVersion: input.version });
    if (!written.ok) return conflict();
    await auditLog('admin.delegation', { before: before.policy, after: policy }, getClientIP(request));
    return NextResponse.json({ policy, version: written.version, saved: true }, { headers });
  } catch (cause) {
    return configWriteErrorResponse(cause) ?? error('Could not save delegated access', 500);
  }
}
