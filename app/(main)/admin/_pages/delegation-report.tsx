'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { apiFetch } from '@/lib/browser-navigation';
import { saveBlobAs } from '@/lib/download-guard';
import { permissionName, roleTitle } from './delegated-permissions';
import { useScheduleText } from './access-hours';
import type { Permission } from '@/lib/admin/permissions';
import type { AccessWindow } from '@/lib/admin/access-window';

interface Report {
  generated: number;
  total: number;
  rows: Array<{
    principal: string; issuer: string; kind: string; role: string; roleId: string;
    permissions: Permission[]; window: AccessWindow | null; expires: number | null; expired: boolean;
  }>;
}

const endpoint = '/api/admin/v1/reports/delegation';

export function DelegationReport({ canExport }: { canExport: boolean }) {
  const t = useTranslations('admin.delegation');
  const [open, setOpen] = useState(false);
  return (
    <details className="rounded-md border border-border p-3 text-sm" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer font-medium">{t('report_title')}</summary>
      {open && <ReportBody canExport={canExport} />}
    </details>
  );
}

function ReportBody({ canExport }: { canExport: boolean }) {
  const t = useTranslations('admin.delegation');
  const tc = useTranslations('common');
  const tCalendar = useTranslations('calendar');
  const schedule = useScheduleText();
  const [state, setState] = useState('all');
  const [page, setPage] = useState(1);
  const [reload, setReload] = useState(0);
  const [report, setReport] = useState<Report>();
  const [error, setError] = useState('');
  const [exporting, setExporting] = useState(false);
  const loadFailed = t('report_load_failed');

  useEffect(() => {
    let stale = false;
    setReport(undefined);
    setError('');
    apiFetch(endpoint + '?state=' + state + '&page=' + page).then(async response => {
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (!stale) setReport(data);
    }).catch(() => { if (!stale) setError(loadFailed); });
    return () => { stale = true; };
  }, [page, state, reload, loadFailed]);

  async function download(format: 'csv' | 'json') {
    setExporting(true);
    setError('');
    try {
      const result = await apiFetch(endpoint + '?state=' + state + '&format=' + format);
      if (!result.ok) throw new Error();
      saveBlobAs(await result.blob(), 'delegated-access.' + format, { kind: 'export', share: false });
    } catch { setError(t('report_export_failed')); }
    finally { setExporting(false); }
  }

  const when = (seconds: number) => new Date(seconds * 1000).toLocaleString();
  return (
    <div className="mt-3 space-y-3">
      <p className="text-muted-foreground">{t('report_intro')}</p>
      <div className="flex flex-wrap items-center gap-2">
        <label>{t('report_filter')} <select disabled={exporting} className="rounded border border-input bg-background p-2" value={state}
          onChange={event => { setPage(1); setState(event.target.value); }}>
          <option value="all">{t('report_all')}</option><option value="current">{t('report_current')}</option>
          <option value="temporary">{t('report_temporary')}</option><option value="expired">{t('report_expired_filter')}</option>
        </select></label>
        <Button type="button" variant="outline" size="sm" onClick={() => setReload(n => n + 1)}>{tc('refresh')}</Button>
        {canExport && ['csv', 'json'].map(format => (
          <Button type="button" variant="outline" size="sm" key={format} disabled={!report || exporting}
            onClick={() => download(format === 'csv' ? 'csv' : 'json')}>{t('report_export', { format: format.toUpperCase() })}</Button>
        ))}
      </div>
      {error && <p role="alert">{error}</p>}
      {!report && !error && <p role="status">{t('report_loading')}</p>}
      {report && <>
        <p role="status">{t('report_total', { count: report.total, date: when(report.generated) })}</p>
        {!report.rows.length && <p>{t('report_empty')}</p>}
        <ul className="divide-y">
          {report.rows.map((row, i) => <li key={i} className="space-y-1 break-words py-2">
            <strong>{row.principal}</strong> · {t('kind', { kind: row.kind })} · {row.issuer}
            <p>{roleTitle(t, row.roleId, row.role)} · {row.permissions.map(p => permissionName(t, p)).join(', ')}</p>
            {row.window && <p>{schedule(row.window)}</p>}
            <p>{row.expires ? (row.expired ? t('report_expired', { date: when(row.expires) }) : t('report_expires', { date: when(row.expires) })) : t('report_no_deadline')}</p>
          </li>)}
        </ul>
        {(page > 1 || report.total > 50) && <div className="flex items-center justify-between">
          <Button type="button" disabled={page === 1} onClick={() => setPage(page - 1)}>{tCalendar('nav_prev')}</Button>
          <span>{t('report_page', { page })}</span>
          <Button type="button" disabled={page * 50 >= report.total} onClick={() => setPage(page + 1)}>{tCalendar('nav_next')}</Button>
        </div>}
      </>}
    </div>
  );
}
