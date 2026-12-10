import { NextRequest, NextResponse } from 'next/server';
import { requireAdminAuth } from '@/lib/admin/session';
import { readAuditLog } from '@/lib/admin/audit';
import { internalServerError } from '@/lib/api/responses';

/**
 * GET /api/admin/audit - Get paginated audit log entries (admin-protected)
 */
export async function GET(request: NextRequest) {
  try {
    const result = await requireAdminAuth(request);
    if ('error' in result) return result.error;

    const page = Math.max(1, parseInt(request.nextUrl.searchParams.get('page') || '1', 10));
    const limit = Math.min(200, Math.max(1, parseInt(request.nextUrl.searchParams.get('limit') || '50', 10)));
    const action = request.nextUrl.searchParams.get('action') || undefined;

    const { entries, total } = await readAuditLog(page, limit, action);

    return NextResponse.json({ entries, total, page, limit }, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    return internalServerError('Audit log read error', error);
  }
}
