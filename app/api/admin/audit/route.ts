import { NextRequest, NextResponse } from 'next/server';
import { getClientIP, requireAdminAuth } from '@/lib/admin/session';
import { auditCorrelationId, auditLog, readAuditLog, type AuditFilters } from '@/lib/admin/audit';
import { AuditExportTooLarge, exportAuditLog } from '@/lib/admin/audit-export';
import { AUDIT_OUTCOMES } from '@/lib/admin/types';
import { storeUnavailableResponse } from '@/lib/admin/store-unavailable-response';
import { logger } from '@/lib/logger';

const noStore = { 'Cache-Control': 'no-store' };

function validDate(value: string): boolean {
  const day = new Date(value);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(day.getTime()) && day.toISOString().startsWith(value);
}

function parseFilters(params: URLSearchParams): AuditFilters | null {
  for (const key of ['q', 'actor', 'action', 'outcome', 'from', 'to', 'format', 'page', 'limit']) {
    if (params.getAll(key).length > 1) return null;
  }
  const q = params.get('q')?.trim();
  const actor = params.get('actor')?.trim();
  const action = params.get('action')?.trim();
  if ((q && q.length > 256) || (actor && actor.length > 256) || (action && action.length > 128)) return null;
  const outcome = AUDIT_OUTCOMES.find(value => value === params.get('outcome'));
  if (params.get('outcome') && !outcome) return null;
  const from = params.get('from') || undefined;
  const to = params.get('to') || undefined;
  if ((from && !validDate(from)) || (to && !validDate(to)) || (from && to && from > to)) return null;
  return { q, actor, action, outcome, from, to };
}

async function download(request: NextRequest, filters: AuditFilters, format: 'json' | 'csv') {
  const ip = getClientIP(request);
  const correlationId = await auditCorrelationId();
  // Search text and filter values may themselves contain private data.
  const detail = { format, filters: Object.entries(filters).filter(([, value]) => value).map(([key]) => key) };
  try {
    const { body, count } = await exportAuditLog(filters, format);
    const date = new Date().toISOString().slice(0, 10);
    const response = new NextResponse(body, {
      headers: {
        ...noStore,
        'Content-Type': format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="bulwark-audit-${date}.${format}"`,
        'X-Content-Type-Options': 'nosniff',
        'X-Correlation-Id': correlationId,
      },
    });
    await auditLog('audit.export', { ...detail, count }, ip, undefined, { correlationId, requirePersistence: true });
    return response;
  } catch (error) {
    await auditLog('audit.export', { ...detail, reason: error instanceof AuditExportTooLarge ? 'too_large' : 'store_error' },
      ip, undefined, { correlationId, outcome: 'failure' });
    if (error instanceof AuditExportTooLarge) {
      return NextResponse.json({ error: error.message }, { status: 413, headers: noStore });
    }
    throw error;
  }
}

/** GET /api/admin/audit — a page of entries, or all matches as a bounded download. */
export async function GET(request: NextRequest) {
  try {
    const result = await requireAdminAuth(request, request.nextUrl.searchParams.has('format') ? 'audit.export' : 'audit.view');
    if ('error' in result) return result.error;

    const params = request.nextUrl.searchParams;
    const filters = parseFilters(params);
    const format = params.get('format');
    const page = Number(params.get('page') ?? 1);
    const size = Number(params.get('limit') ?? 50);
    if (!filters || (format && format !== 'csv' && format !== 'json') ||
        !Number.isSafeInteger(page) || page < 1 || page > 1_000_000 || !Number.isSafeInteger(size) || size < 1) {
      return NextResponse.json({ error: 'Invalid audit filters or page' }, { status: 400, headers: noStore });
    }
    if (format === 'csv' || format === 'json') return await download(request, filters, format);

    const limit = Math.min(200, size);
    const { entries, total } = await readAuditLog(page, limit, filters);
    return NextResponse.json({ entries, total, page, limit }, { headers: noStore });
  } catch (error) {
    const unavailable = storeUnavailableResponse(error);
    if (unavailable) return unavailable;
    logger.error('Audit log read error', { error: error instanceof Error ? error.message : 'Unknown error' });
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: noStore });
  }
}
