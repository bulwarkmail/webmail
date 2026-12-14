import { NextResponse } from 'next/server';
import { requireAdminAuth } from '@/lib/admin/session';

/** Session-authoritative. Never accept a caller-supplied identity or groups. */
export async function GET(request: Request) {
  const auth = await requireAdminAuth(request, 'identity');
  if ('error' in auth) return auth.error;
  const { delegation, exp } = auth.payload;
  return NextResponse.json({
    scope: 'installation',
    fullAccess: !delegation,
    permissions: delegation?.permissions ?? ['*'],
    expires: exp,
  }, { headers: { 'Cache-Control': 'no-store' } });
}
