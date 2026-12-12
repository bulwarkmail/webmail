import { NextResponse } from 'next/server';
import { requireAdminAuth, getClientIP } from '@/lib/admin/session';
import { policyHistory } from '@/lib/admin/policy-history';
import { auditLog } from '@/lib/admin/audit';
import { storeUnavailableResponse } from '@/lib/admin/store-unavailable-response';

const headers = { 'Cache-Control': 'no-store' };

export async function GET(request: Request) {
  try {
    const auth = await requireAdminAuth(request);
    if ('error' in auth) return auth.error;
    if (process.env.ADMIN_POLICY_HISTORY !== 'true') return NextResponse.json({ enabled: false }, { headers });
    const version = new URL(request.url).searchParams.get('version');
    const rows = await policyHistory();
    if (version === null) {
      return NextResponse.json({ enabled: true, versions: rows.map(({ version, captured }) => ({ version, captured })) }, { headers });
    }
    const selected = rows.find(row => row.version === version);
    if (!selected) return NextResponse.json({ error: 'Snapshot no longer available' }, { status: 404, headers });
    await auditLog('policy.preview', { version }, getClientIP(request));
    return NextResponse.json(selected, { headers });
  } catch (error) {
    return storeUnavailableResponse(error) ?? NextResponse.json({ error: 'Cannot read policy history' }, { status: 500, headers });
  }
}
