import { NextResponse } from 'next/server';
import { auditLog } from '@/lib/admin/audit';
import { csvCell } from '@/lib/admin/audit-export';
import { delegatedPermissions, enabled, readAccess } from '@/lib/admin/delegation';
import { describeWindow } from '@/lib/admin/access-window';
import { rolePermissions, roleName } from '@/lib/admin/permissions';
import { requireAdminAuth, getClientIP } from '@/lib/admin/session';
import { storeUnavailableResponse } from '@/lib/admin/store-unavailable-response';

const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const failure = (error: string, status: number) => NextResponse.json({ error }, { status, headers });

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const format = params.get('format');
  const action = format === null ? 'roles.report' : 'roles.export';
  try {
    const auth = await requireAdminAuth(request, format === null ? 'roles.view' : 'roles.export');
    if ('error' in auth) return auth.error;
    if (!enabled()) return failure('Delegation is disabled', 404);
    const page = params.get('page') ?? '1';
    const state = params.get('state') ?? 'all';
    if ([...params.keys()].some(k => !['format', 'page', 'state'].includes(k) || params.getAll(k).length > 1) ||
        (format !== null && (!['csv', 'json'].includes(format) || params.has('page'))) ||
        !['all', 'expired', 'current', 'temporary'].includes(state) || !/^[1-9][0-9]{0,2}$/.test(page)) {
      return failure('Invalid report options', 400);
    }
    const { policy, version } = await readAccess();
    if (auth.payload.delegation && auth.payload.delegation.version !== version) return failure('Access changed', 401);
    const now = Math.floor(Date.now() / 1000);
    const offset = (Number(page) - 1) * 50;
    const assignments = policy.assignments.filter(a => {
      const expired = a.expires !== undefined && a.expires <= now;
      return state === 'all' || (state === 'expired' ? expired : !expired && (state === 'current' || !!a.expires));
    });
    const rows = (format ? assignments : assignments.slice(offset, offset + 50)).map(a => ({
      principal: a.principal, kind: a.kind, issuer: a.issuer,
      role: roleName(policy, a.role),
      schedule: a.window ? describeWindow(a.window) : null,
      permissions: delegatedPermissions.filter(p => rolePermissions(policy, a.role).includes(p)),
      expires: a.expires ?? null, expired: a.expires !== undefined && a.expires <= now,
      // For the page, which names built-in roles and schedules in the admin's language.
      ...(!format && { roleId: a.role, window: a.window ?? null }),
    }));
    const report = { generated: now, total: assignments.length, rows };
    const body = format === 'csv'
      ? ['principal,kind,issuer,role,permissions,expires,expired,generated,schedule', ...rows.map(row =>
        [row.principal, row.kind, row.issuer, row.role, row.permissions.join(' '),
          String(row.expires ?? ''), String(row.expired), String(now), row.schedule ?? ''].map(csvCell).join(','))].join('\r\n') + '\r\n'
      : JSON.stringify(report);
    await auditLog(action, { state, format: format ?? 'page', count: rows.length }, getClientIP(request),
      undefined, { requirePersistence: true });
    return new NextResponse(body, { headers: {
      ...headers, 'Content-Type': format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8',
      ...(format && { 'Content-Disposition': 'attachment; filename="delegated-access.' + format + '"' }),
    } });
  } catch (error) {
    return storeUnavailableResponse(error) ?? failure('Could not generate the delegated access report', 500);
  }
}
