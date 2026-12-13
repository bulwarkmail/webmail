import { NextResponse } from 'next/server';
import { readJsonBody } from '@/lib/api/json-body';
import { auditLog } from '@/lib/admin/audit';
import { configManager } from '@/lib/admin/config-manager';
import { getClientIP, requireAdminAuth } from '@/lib/admin/session';
import { revokeSelectedSessions, SessionChanged, listSessions } from '@/lib/admin/session-inventory';
import { isAdminPasswordLoginOn } from '@/lib/admin/sign-in-options';
import { storeUnavailableResponse } from '@/lib/admin/store-unavailable-response';

const headers = { 'Cache-Control': 'no-store' };

function unavailable(error: unknown) {
  if (error instanceof SessionChanged) return NextResponse.json({ error: error.message }, { status: 409, headers });
  return storeUnavailableResponse(error) ??
    NextResponse.json({ error: 'Could not access session records' }, { status: 500, headers });
}

export async function GET(request: Request) {
  try {
    const auth = await requireAdminAuth(request, 'sessions.view');
    if ('error' in auth) return auth.error;
    if (process.env.ADMIN_SESSION_INVENTORY !== 'true') return NextResponse.json({ enabled: false }, { headers });
    await configManager.ensureLoaded();
    const rows = await listSessions(auth.payload, isAdminPasswordLoginOn());
    const offset = Number(new URL(request.url).searchParams.get('offset'));
    if (!Number.isSafeInteger(offset) || offset < 0) {
      return NextResponse.json({ error: 'Invalid offset' }, { status: 400, headers });
    }
    return NextResponse.json({ enabled: true, sessions: rows.slice(offset, offset + 50), total: rows.length }, { headers });
  } catch (error) {
    return unavailable(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireAdminAuth(request, 'sessions.delete');
    if ('error' in auth) return auth.error;
    if (process.env.ADMIN_SESSION_INVENTORY !== 'true') return new NextResponse(null, { status: 404 });
    const body = await readJsonBody(request);
    const ids = body?.ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > 50 || new Set(ids).size !== ids.length ||
        !ids.every(id => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id))) {
      return NextResponse.json({ error: 'Select between 1 and 50 distinct sessions' }, { status: 400, headers });
    }
    const targets = await revokeSelectedSessions(auth.payload, ids);
    const revoked = targets.map(row => row.id);
    if (revoked.length) await auditLog('admin.sessions_revoked', { references: revoked, targets }, getClientIP(request));
    return NextResponse.json({ revoked }, { headers });
  } catch (error) {
    return unavailable(error);
  }
}
