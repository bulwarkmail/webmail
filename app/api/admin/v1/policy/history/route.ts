import { NextResponse } from 'next/server';
import { requireAdminAuth, getClientIP } from '@/lib/admin/session';
import { policyHistory } from '@/lib/admin/policy-history';
import { auditLog } from '@/lib/admin/audit';
import { storeUnavailableResponse } from '@/lib/admin/store-unavailable-response';
import { noStore } from '@/lib/api/no-store';

export const GET = noStore(async function GET(request: Request) {
  try {
    const auth = await requireAdminAuth(request);
    if ('error' in auth) return auth.error;
    if (process.env.ADMIN_POLICY_HISTORY !== 'true') return NextResponse.json({ enabled: false });
    const version = new URL(request.url).searchParams.get('version');
    const rows = await policyHistory();
    if (version === null) {
      return NextResponse.json({ enabled: true, versions: rows.map(({ version, captured }) => ({ version, captured })) });
    }
    const selected = rows.find(row => row.version === version);
    if (!selected) return NextResponse.json({ error: 'Snapshot no longer available' }, { status: 404 });
    await auditLog('policy.preview', { version }, getClientIP(request));
    return NextResponse.json(selected);
  } catch (error) {
    return storeUnavailableResponse(error) ?? NextResponse.json({ error: 'Cannot read policy history' }, { status: 500 });
  }
});
