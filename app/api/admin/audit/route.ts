import { NextRequest, NextResponse } from 'next/server';
import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import { loadCatalog } from '@/i18n/catalog';
import { routing, type Locale } from '@/i18n/routing';
import { getClientIP, requireAdminAuth } from '@/lib/admin/session';
import { auditCorrelationId, auditLog, readAuditLog, type AuditFilters } from '@/lib/admin/audit';
import { AuditExportTooLarge, exportAuditLog } from '@/lib/admin/audit-export';
import type { Translate } from '@/lib/admin/audit-format';
import { AUDIT_OUTCOMES } from '@/lib/admin/types';
import { storeUnavailableResponse } from '@/lib/admin/store-unavailable-response';
import { internalServerError } from '@/lib/api/responses';

const noStore = { 'Cache-Control': 'no-store' };

function validDate(value: string): boolean {
  const day = new Date(value);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(day.getTime()) && day.toISOString().startsWith(value);
}

function parseFilters(params: URLSearchParams): AuditFilters | null {
  for (const key of ['q', 'actor', 'action', 'outcome', 'from', 'to', 'format', 'page', 'limit', 'lang']) {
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

/**
 * The log's words in the language the page shows it in (`lang`): a search then also
 * finds the names the admin reads, besides the English ones it matches anyway.
 */
async function searchWords(filters: AuditFilters, lang: string | null): Promise<Translate | undefined> {
  if (!lang || lang === 'en' || !(filters.q || filters.actor)) return undefined;
  const messages = await loadCatalog(lang) as AbstractIntlMessages;
  const t = createTranslator({ locale: lang, messages, namespace: 'admin.logs' });
  // The catalog is not typed, so the translator knows no keys.
  return (key, values) => t(key as never, values as never);
}

async function download(request: NextRequest, filters: AuditFilters, format: 'json' | 'csv', words?: Translate) {
  const ip = getClientIP(request);
  const correlationId = await auditCorrelationId();
  // Search text and filter values may themselves contain private data.
  const detail = { format, filters: Object.entries(filters).filter(([, value]) => value).map(([key]) => key) };
  try {
    const { body, count } = await exportAuditLog(filters, format, words);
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
    const lang = params.get('lang');
    const page = Number(params.get('page') ?? 1);
    const size = Number(params.get('limit') ?? 50);
    if (!filters || (format && format !== 'csv' && format !== 'json') || (lang !== null && !routing.locales.includes(lang as Locale)) ||
        !Number.isSafeInteger(page) || page < 1 || page > 1_000_000 || !Number.isSafeInteger(size) || size < 1) {
      return NextResponse.json({ error: 'Invalid audit filters or page' }, { status: 400, headers: noStore });
    }
    const words = await searchWords(filters, lang);
    if (format === 'csv' || format === 'json') return await download(request, filters, format, words);

    const limit = Math.min(200, size);
    const { entries, total } = await readAuditLog(page, limit, filters, words);
    return NextResponse.json({ entries, total, page, limit }, { headers: noStore });
  } catch (error) {
    const unavailable = storeUnavailableResponse(error);
    if (unavailable) return unavailable;
    return internalServerError('Audit log read error', error, { headers: noStore });
  }
}
