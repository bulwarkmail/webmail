'use client';

import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { ChevronRight, RefreshCw, Loader2, Logs } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { AdminPageHeader } from '@/components/admin/page-header';
import { EmptyState } from '@/components/admin/empty-state';
import { useAdminFeedback } from '@/components/admin/feedback';
import { inputClass } from '@/components/admin/config-items';
import { DateField } from '@/components/ui/date-field';
import { AUDIT_OUTCOMES, type AuditEntry } from '@/lib/admin/types';
import { AUDIT_ACTION_LABELS, auditActionLabel, formatAuditActor, formatAuditDetail } from '@/lib/admin/audit-format';
import { apiFetch } from '@/lib/browser-navigation';
import { saveBlobAs } from '@/lib/download-guard';
import { cn } from '@/lib/cn';
import { useAdminNavText } from '@/components/admin/admin-nav-text';

const limit = 50;
const emptyFilters = { q: '', actor: '', action: '', outcome: '', from: '', to: '' };
const OUTCOME_KEYS = { success: 'outcome_success', failure: 'outcome_failure', denied: 'outcome_denied', unknown: 'outcome_unknown' } as const;
const fieldClass = cn(inputClass, 'w-full min-w-0');

function AuditRow({ entry }: { entry: AuditEntry }) {
  const t = useTranslations('admin.logs');
  const who = formatAuditActor(entry.actor, t);
  return (
    <details className="group">
      <summary className="flex items-start gap-2 py-3 cursor-pointer list-none hover:bg-muted/20 [&::-webkit-details-marker]:hidden">
        <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground group-open:rotate-90 rtl:group-open:-rotate-90" aria-hidden />
        <span className="grid flex-1 min-w-0 gap-x-4 gap-y-1 text-sm sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_auto]">
          <span className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-medium break-words" title={entry.action}>{auditActionLabel(entry.action, t, entry.detail)}</span>
            <span className={cn('text-xs', entry.outcome === 'failure' || entry.outcome === 'denied' ? 'text-destructive' : 'text-muted-foreground')}>
              {t(OUTCOME_KEYS[entry.outcome])}
            </span>
          </span>
          <span className="flex flex-wrap items-baseline gap-x-2 break-all">
            {who && <span>{who}</span>}
            <span className="font-mono text-xs text-muted-foreground">{entry.ip}</span>
          </span>
          <time dateTime={entry.ts} className="text-xs text-muted-foreground tabular-nums sm:text-end">
            {new Date(entry.ts).toISOString().slice(0, 19).replace('T', ' ')} UTC
          </time>
          <span className="truncate text-xs text-muted-foreground sm:col-span-3 empty:hidden">{formatAuditDetail(entry.detail, t)}</span>
        </span>
      </summary>
      <pre className="pb-3 ps-6 whitespace-pre-wrap break-all text-xs text-foreground" dir="ltr">{JSON.stringify(entry, null, 2)}</pre>
    </details>
  );
}

export function LogsPage({ canExport = true }: { canExport?: boolean } = {}) {
  const nav = useAdminNavText();
  const t = useTranslations('admin.logs');
  const tCommon = useTranslations('common');
  const tCalendar = useTranslations('calendar');
  const locale = useLocale();
  const setMessage = useAdminFeedback();
  const [filters, setFilters] = useState(emptyFilters);
  const [page, setPage] = useState(1);
  const [refresh, setRefresh] = useState(0);
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [exporting, setExporting] = useState(false);

  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value.trim()) params.set(key, value.trim());
  }
  // The server matches the English names of actions and admins, and with the
  // language also the names this page shows.
  if (locale !== 'en' && (params.has('q') || params.has('actor'))) params.set('lang', locale);
  const query = params.toString();
  const invalidDates = !!(filters.from && filters.to && filters.from > filters.to);

  function change(key: keyof typeof filters, value: string) {
    setFilters(current => ({ ...current, [key]: value }));
    setPage(1);
  }

  useEffect(() => {
    if (invalidDates) return;
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setLoadFailed(false);
    async function load() {
      const search = new URLSearchParams(query);
      search.set('page', String(page));
      search.set('limit', String(limit));
      try {
        const res = await apiFetch(`/api/admin/audit?${search}`, { signal });
        if (!res.ok) throw new Error();
        const data = await res.json();
        if (signal.aborted) return;
        const last = Math.max(1, Math.ceil(data.total / limit));
        if (page > last) {
          setPage(last);
          return;
        }
        setEntries(data.entries);
        setTotal(data.total);
      } catch {
        if (signal.aborted) return;
        setEntries([]);
        setTotal(0);
        setLoadFailed(true);
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    }
    // Text searches scan the retained log. Wait for typing to pause.
    const timer = setTimeout(load, query ? 250 : 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, page, refresh, invalidDates]);

  async function download(format: 'csv' | 'json') {
    setExporting(true);
    try {
      const search = new URLSearchParams(query);
      search.set('format', format);
      const res = await apiFetch(`/api/admin/audit?${search}`);
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setMessage({ type: 'error', text: data.error || t('export_failed') });
        return;
      }
      const date = new Date().toISOString().slice(0, 10);
      saveBlobAs(await res.blob(), `bulwark-audit-${date}.${format}`, { kind: 'export', share: false });
    } catch {
      setMessage({ type: 'error', text: t('export_failed') });
    } finally {
      setExporting(false);
    }
  }

  const totalPages = Math.max(1, Math.ceil(total / limit));

  return (
    <div>
      <AdminPageHeader
        title={nav.page('logs')}
        description={nav.description('logs')}
        actions={(
          <Button type="button" variant="outline" size="sm" className="gap-2" onClick={() => setRefresh(r => r + 1)} disabled={loading || invalidDates}>
            <RefreshCw className="size-4" aria-hidden /> {tCommon('refresh')}
          </Button>
        )}
      />

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <input type="search" className={cn(fieldClass, 'col-span-2')} maxLength={256} placeholder={t('search_placeholder')}
          aria-label={t('search_label')} value={filters.q} onChange={e => change('q', e.target.value)} />
        <input type="search" className={cn(fieldClass, 'col-span-2')} maxLength={256} placeholder={t('filter_admin_placeholder')}
          aria-label={t('filter_admin')} value={filters.actor} onChange={e => change('actor', e.target.value)} />
        <select className={cn(fieldClass, 'self-end')} aria-label={t('filter_action')} value={filters.action} onChange={e => change('action', e.target.value)}>
          <option value="">{t('all_actions')}</option>
          {Object.keys(AUDIT_ACTION_LABELS).map(id => <option key={id} value={id}>{auditActionLabel(id, t)}</option>)}
        </select>
        <select className={cn(fieldClass, 'self-end')} aria-label={t('filter_outcome')} value={filters.outcome} onChange={e => change('outcome', e.target.value)}>
          <option value="">{t('all_outcomes')}</option>
          {AUDIT_OUTCOMES.map(value => <option key={value} value={value}>{t(OUTCOME_KEYS[value])}</option>)}
        </select>
        {(['from', 'to'] as const).map(key => (
          <label key={key} className="grid min-w-0 gap-1 text-xs text-muted-foreground">
            {key === 'from' ? t('from') : t('to')}
            <DateField className="min-w-0" inputClassName="px-2 py-1.5" value={filters[key]} aria-invalid={invalidDates} onChange={value => change(key, value)} />
          </label>
        ))}
      </div>

      <div className="my-4 flex flex-wrap items-center gap-2">
        <span className="me-auto text-xs text-muted-foreground" role="status">
          {invalidDates ? t('invalid_dates') : loading ? t('searching') : loadFailed ? '' : t('entries', { count: total })}
        </span>
        {query && (
          <Button type="button" variant="ghost" size="sm" onClick={() => { setFilters(emptyFilters); setPage(1); }}>
            {t('clear_filters')}
          </Button>
        )}
        {canExport && (['csv', 'json'] as const).map(format => (
          <Button key={format} type="button" variant="outline" size="sm" onClick={() => download(format)}
            disabled={loading || invalidDates || exporting || !total}>
            {t('export', { format: format.toUpperCase() })}
          </Button>
        ))}
      </div>

      {!invalidDates && (loading && !entries.length ? (
        <div className="flex justify-center py-10"><Loader2 className="size-4 animate-spin" aria-hidden /></div>
      ) : !entries.length ? (
        <EmptyState icon={Logs} title={loadFailed ? t('load_failed') : t('empty')}
          hint={loadFailed ? t('hint_retry') : query ? t('hint_filters') : t('hint_empty')} />
      ) : (
        <div className="divide-y divide-border border-y border-border" aria-busy={loading}>
          {entries.map((entry, i) => <AuditRow key={`${entry.ts}-${entry.correlationId}-${i}`} entry={entry} />)}
        </div>
      ))}

      {!invalidDates && totalPages > 1 && (
        <div className="mt-4 flex items-center justify-between">
          <p className="text-xs text-muted-foreground">{t('page', { page, total: totalPages })}</p>
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setPage(p => p - 1)} disabled={loading || page === 1}>
              {tCalendar('nav_prev')}
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => setPage(p => p + 1)} disabled={loading || page === totalPages}>
              {tCalendar('nav_next')}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
